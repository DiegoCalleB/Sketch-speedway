import React, { useRef, useEffect, useCallback, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { PerspectiveCamera } from '@react-three/drei';
import {
  Point,
  Track,
  Player,
  RaceCarState,
  Particle,
  CarStats,
  TelemetrySample,
  PlayerTelemetry,
  RaceResultItem,
  PaceStrategyMode
} from '../types';
import {
  checkSegmentCrossing,
  distToSegment,
  generateAIPath,
  computeTelemetryEvaluation,
  resampleAndSmoothPath,
  getTrackSurfaceInfo,
  clampDrawnPointToTrackCorridor,
  getMaxSafeCornerSpeed,
  analyzeDrawnPathSafety,
  getPerfectLapGuide,
  F1_KMH_FACTOR,
  SegmentSafetyInfo
} from '../utils/tracks';
import { stepVehiclePhysics, resolveCarCollisions } from '../utils/vehiclePhysics';
import { useGameStore } from '../store/gameStore';
import { tutorialSeen, markTutorialSeen } from '../utils/progress';
import {
  advanceGuidedTutorial,
  initialGuidedStep,
  type GuidedTutorialEvent,
  type GuidedTutorialStep
} from '../utils/firstRun';
import { canOfferSameLineRematch } from '../utils/rematch';
import {
  validateStroke,
  strokeSegmentCrossesGate,
  undoLastSegment,
  strokeFailureMessage,
  finishCrossingAccepted,
  finishSmoothingVector,
  type StrokeFailureKind
} from '../utils/forgivingDraw';
import { PRIMARY_CTA_CLASS } from '../utils/uiTheme';
import {
  createGovernorState,
  effectivePhaseDpr,
  phaseRenderProfile,
  stepGovernor,
  updateFrameEma,
  type GovernorState,
  type QualityDevice,
  type QualityLevel
} from '../utils/qualityGovernor';
import { audio } from '../utils/audio';
import { lodCapForQuality } from '../utils/carLod';
import { createConfettiBurst, stepConfettiParticle } from '../utils/confetti';
import { haptics } from '../utils/haptics';
import {
  Play,
  Pause,
  RotateCcw,
  AlertCircle,
  HelpCircle,
  Maximize2,
  Minimize2,
  CheckCircle2,
  Flag,
  Trophy,
  Video,
  Camera,
  Eye,
  Smartphone,
  AlertTriangle,
  Sparkles,
  Home,
  Zap,
  Rocket,
  Lightbulb,
  Sun,
  Sunset,
  Moon,
  CloudRain,
  CloudOff,
  Bell,
  BatteryCharging,
  Wrench,
  LifeBuoy,
  Scale
} from 'lucide-react';

import { CanvasErrorBoundary } from './CanvasErrorBoundary';
import { TrackMesh } from './ThreeGame/TrackMesh';
import { Environment3D } from './ThreeGame/Environment3D';
import { Car3D } from './ThreeGame/Car3D';
import { GlowingSpline } from './ThreeGame/GlowingSpline';
import { SmokeParticles } from './ThreeGame/SmokeParticles';
import { Skidmarks3D, SkidmarkPoint } from './ThreeGame/Skidmarks3D';
import { CameraDirector, RaceCameraMode } from './ThreeGame/CameraDirector';
import { SceneAtmosphere, LightingPreset } from './ThreeGame/SceneAtmosphere';
import { PostProcessingEffects } from './ThreeGame/PostProcessingEffects';
import { CarScreenProjector, RacingOverlayCanvas } from './ThreeGame/RacingOverlayCanvas';
import { ProjectedCarScreenPoint } from './ThreeGame/renderLayers';

import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Scene loading gate — ROUND 2 (2026-12-26). Round 1 (layout-effect
// instancing + a probe counting 4 frames) was NOT enough on a real Galaxy
// S23: the circuit still appeared "in phases". Root cause found in three.js
// itself: on Android Chrome (ANGLE + KHR_parallel_shader_compile) GLSL
// programs link in the background in the GPU process, so the first frames
// are "rendered" while whole material groups are still missing on screen —
// each group pops in when its program finishes linking. The round-1 probe
// also counted frames at priority 0, i.e. BEFORE PostProcessingEffects
// (priority 1) actually rendered them, and nothing pre-uploaded the many
// procedural CanvasTextures, which first-bind (upload) on first visible use.
//
// This gate therefore only opens when ALL of the following are true for the
// current loadKey:
//   (a) the scene is fully mounted (this component remounts per loadKey and
//       its effect runs after every sibling layout effect: instancing,
//       PMREM environment, light layers),
//   (b) every texture in the scene has been uploaded to the GPU
//       (gl.initTexture over every material property + shader uniforms),
//   (c) every shader program in the scene — both render layers, culled or
//       not — has been pre-compiled AND the driver reports it ready
//       (gl.compileAsync, which polls KHR_parallel_shader_compile
//       completion; sync gl.compile fallback), and
//   (d) 6 further frames have been rendered by the real pipeline AFTER
//       warmup (counted at priority 2, after the priority-1 render pass),
//       which also warms the shadow maps and any per-pass program variants.
// A 7 s timeout keeps the gate honest but never traps the player.
// ---------------------------------------------------------------------------
const SceneWarmupGate: React.FC<{
  loadKey: string;
  onWarmed: (key: string) => void;
  onReady: (key: string) => void;
}> = ({ loadKey, onWarmed, onReady }) => {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const warmedRef = useRef(false);
  const framesRef = useRef(0);
  const readySentRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    warmedRef.current = false;
    framesRef.current = 0;
    readySentRef.current = false;

    const warmup = async () => {
      try {
        // (b) Upload every texture in the scene to the GPU up-front.
        const seenMats = new Set<THREE.Material>();
        const seenTex = new Set<THREE.Texture>();
        const scanValue = (v: unknown) => {
          const t = v as THREE.Texture | null;
          if (t && (t as unknown as { isTexture?: boolean }).isTexture && !seenTex.has(t)) {
            seenTex.add(t);
            try {
              gl.initTexture(t);
            } catch {
              // best-effort: a failed pre-upload just falls back to first use
            }
          }
        };
        scene.traverse((obj) => {
          const mat = (obj as THREE.Mesh).material as
            | THREE.Material
            | THREE.Material[]
            | undefined;
          if (!mat) return;
          const mats = Array.isArray(mat) ? mat : [mat];
          for (const m of mats) {
            if (seenMats.has(m)) continue;
            seenMats.add(m);
            Object.values(m as unknown as Record<string, unknown>).forEach(scanValue);
            const uniforms = (m as THREE.ShaderMaterial).uniforms;
            if (uniforms) {
              Object.values(uniforms).forEach((u) =>
                scanValue((u as { value?: unknown } | null)?.value)
              );
            }
          }
        });

        // (c) Pre-compile every program (compile traverses ALL materials in
        // the scene regardless of frustum; layers only affect light
        // gathering, so enable every layer to match both render passes) and
        // wait until the driver reports the programs ready.
        const prevMask = camera.layers.mask;
        camera.layers.enableAll();
        let readyPromise: Promise<unknown> | null = null;
        try {
          if (typeof gl.compileAsync === 'function') {
            readyPromise = gl.compileAsync(scene, camera) as Promise<unknown>;
          } else {
            gl.compile(scene, camera);
          }
        } finally {
          // compile()/compileAsync() run their scene traversal synchronously;
          // restore the camera mask before awaiting driver readiness so the
          // live pipeline keeps rendering with its own layer setup.
          camera.layers.mask = prevMask;
        }
        if (readyPromise) {
          await Promise.race([
            readyPromise,
            new Promise((res) => setTimeout(res, 7000))
          ]);
        }
      } catch {
        // Warmup is best-effort: fall through to post-warmup frame counting.
      }
      if (cancelled) return;
      warmedRef.current = true;
      onWarmed(loadKey);
    };
    void warmup();
    return () => {
      cancelled = true;
    };
  }, [gl, scene, camera, loadKey, onWarmed]);

  // (d) Count frames only after warmup, at priority 2 — after
  // PostProcessingEffects (priority 1) has actually rendered each frame.
  useFrame(() => {
    if (!warmedRef.current || readySentRef.current) return;
    framesRef.current += 1;
    if (framesRef.current >= 6) {
      readySentRef.current = true;
      onReady(loadKey);
    }
  }, 2);

  return null;
};

interface GovernorMeterState {
  emaMs: number;
  lastTs: number;
  state: GovernorState;
}

// ---------------------------------------------------------------------------
// FrameGovernorMeter (Fase 6) — feeds the pure quality governor with a
// frame-time EMA measured inside the Canvas, so it covers BOTH phases (the
// old particle governor only ever ran inside the racing simulation loop,
// yet the top-down drawing view is the most expensive frame in the game).
// Priority 0: it runs before PostProcessingEffects (priority 1) renders, and
// it only writes refs — a new target level is applied by GameCanvas at safe
// moments, never from here.
// ---------------------------------------------------------------------------
const FrameGovernorMeter: React.FC<{
  meterRef: { current: GovernorMeterState };
  onTarget: (level: QualityLevel) => void;
}> = ({ meterRef, onTarget }) => {
  const targetRef = useRef(onTarget);
  targetRef.current = onTarget;
  useFrame(() => {
    const m = meterRef.current;
    const now = performance.now();
    if (m.lastTs > 0) {
      m.emaMs = updateFrameEma(m.emaMs, now - m.lastTs);
      const next = stepGovernor(m.state, m.emaMs, now);
      if (next !== m.state) {
        const levelChanged = next.level !== m.state.level;
        m.state = next;
        if (levelChanged) targetRef.current(next.level);
      }
    }
    m.lastTs = now;
  });
  return null;
};

// ---------------------------------------------------------------------------
// ShadowMapFreeze (Puerto C) — while the phase profile says the shadow map
// is frozen (drawing phase), render it exactly once per scene and stop the
// per-frame shadow depth pass over the whole circuit. The drawing scene is
// static (parked cars, fixed sun), so the frozen map is visually identical;
// freezing via autoUpdate (instead of toggling light castShadow) avoids the
// material recompiles a shadow-count change would trigger at every phase
// flip. `refreshKey` is the scene load key: a new circuit/lighting/weather
// re-renders the map once even if the freeze never lifted.
// ---------------------------------------------------------------------------
const ShadowMapFreeze: React.FC<{ frozen: boolean; refreshKey: string }> = ({
  frozen,
  refreshKey
}) => {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    if (frozen) {
      gl.shadowMap.autoUpdate = false;
      gl.shadowMap.needsUpdate = true;
    } else {
      gl.shadowMap.autoUpdate = true;
    }
    return () => {
      gl.shadowMap.autoUpdate = true;
    };
  }, [gl, frozen, refreshKey]);
  return null;
};

interface GameCanvasProps {
  track: Track;
  players: Player[];
  carStats: Record<string, CarStats>;
  activePlayerIndex: number;
  phase: 'drawing' | 'racing';
  onPathDrawn: (playerId: string, path: Point[]) => void;
  onStartRace?: () => void;
  onRaceFinished: (results: RaceResultItem[]) => void;
  onRestart: () => void;
}

export const GameCanvas: React.FC<GameCanvasProps> = ({
  track,
  players,
  carStats,
  activePlayerIndex,
  phase,
  onPathDrawn,
  onStartRace,
  onRaceFinished
}) => {
  // Default to full-viewport mode automatically during drawing and racing so the user has maximum space!
  const [isVirtualFullscreen, setIsVirtualFullscreen] = useState(true);
  const [isMobileDevice, setIsMobileDevice] = useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 768
      : false
  );
  const [isPortraitTrack, setIsPortraitTrack] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight > window.innerWidth * 1.04 : false
  );
  const [manualOrientationOverride, setManualOrientationOverride] = useState<boolean | null>(null);

  // Drawing states
  const [isDrawing, setIsDrawing] = useState(false);
  const [hasDrawnPoints, setHasDrawnPoints] = useState(false);
  const [activeSpeed, setActiveSpeed] = useState<number | null>(null);
  const [activeMaxSafeSpeed, setActiveMaxSafeSpeed] = useState<number | null>(null);
  const [activeSafetyStatus, setActiveSafetyStatus] = useState<SegmentSafetyInfo['status']>('safe_corner');
  const [drawingError, setDrawingError] = useState<string | null>(null);
  // Dibujo indulgente (Fase 3): fallo de validación al soltar. El trazo se
  // conserva en pantalla y el error queda marcado hasta corregirlo; este
  // estado NO caduca como el toast de drawingError.
  const [strokeError, setStrokeError] = useState<{
    kind: StrokeFailureKind;
    nextCheckpointIndex: number | null;
    message: string;
  } | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const [showPerfectLap, setShowPerfectLap] = useState(false);
  const [ghostFloatIdx, setGhostFloatIdx] = useState(0);
  const [countdownValue, setCountdownValue] = useState<string | null>(null);
  const [drawingSectorProgress, setDrawingSectorProgress] = useState(0);
  const [lapSavedNotice, setLapSavedNotice] = useState<string | null>(null);
  const [inspectLapIndex, setInspectLapIndex] = useState(0);
  const [redrawLapTarget, setRedrawLapTarget] = useState<number | null>(null);
  const [cameraMode, setCameraMode] = useState<RaceCameraMode>('helicopter');
  const [focusedPlayerId, setFocusedPlayerId] = useState<string | null>(null);

  // Global 3D Atmosphere (Time-of-Day + Dynamic Wet/Dry Weather) & Multi-Lap states
  const lightingPreset = useGameStore((s) => s.lightingPreset);
  const setLightingPreset = useGameStore((s) => s.setLightingPreset);
  const weather = useGameStore((s) => s.weather);
  const setWeather = useGameStore((s) => s.setWeather);
  const totalLaps = useGameStore((s) => s.totalLaps);
  const setTotalLaps = useGameStore((s) => s.setTotalLaps);
  const [paceMode, setPaceMode] = useState<PaceStrategyMode>('balanced');
  const paceModeRef = useRef<PaceStrategyMode>('balanced');
  const [lapBannerText, setLapBannerText] = useState<{ kind: 'final' | 'lap'; text: string } | null>(null);
  const lapBannerTimerRef = useRef<any>(null);

  // Adaptive 60 FPS Quality Governor refs & state (Mobile & Desktop)
  const qualityScaleRef = useRef<number>(1.0);
  const smoothFrameMsRef = useRef<number>(16.67);
  // Shadow map size is decided ONCE up-front from the device (never changed
  // mid-race by the quality governor — that caused a visible quality jump).
  const [adaptiveShadowSize] = useState<number>(() =>
    typeof window !== 'undefined' &&
    (window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 768)
      ? 1024
      : 2048
  );

  // --- Frame-budget governor (Fase 6): DPR cap + post-processing tiers ---
  // The pure stepGovernor (utils/qualityGovernor) watches the frame EMA fed
  // by FrameGovernorMeter and produces a TARGET level with hysteresis. The
  // target is only APPLIED at safe moments — loading gate up, phase change
  // (drawing ↔ racing), lap boundary, stroke end — so a DPR realloc or a
  // post-composer rebuild never lands mid-curve or mid-stroke. The older
  // particle/rain scaling above stays as-is: it is gradual and invisible,
  // while DPR/post changes are step changes and need the safe moments.
  // Mobile starts from a prudent budget: 'high' already caps DPR at 1.5.
  const governorDevice: QualityDevice = isMobileDevice ? 'mobile' : 'desktop';
  const governorMeterRef = useRef<GovernorMeterState>({
    emaMs: 16.67,
    lastTs: 0,
    state: createGovernorState(typeof performance !== 'undefined' ? performance.now() : 0)
  });
  const [appliedQuality, setAppliedQuality] = useState<QualityLevel>('high');
  const appliedQualityRef = useRef<QualityLevel>('high');
  const pendingQualityRef = useRef<QualityLevel>('high');
  const applyPendingQuality = useCallback(() => {
    if (pendingQualityRef.current !== appliedQualityRef.current) {
      appliedQualityRef.current = pendingQualityRef.current;
      setAppliedQuality(pendingQualityRef.current);
    }
  }, []);
  const applyPendingQualityRef = useRef(applyPendingQuality);
  applyPendingQualityRef.current = applyPendingQuality;
  const handleGovernorTarget = useCallback((level: QualityLevel) => {
    pendingQualityRef.current = level;
  }, []);
  const [devicePixelRatio] = useState<number>(() =>
    typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  );
  // Phase render profile (Puerto C, §36.5): the drawing phase renders with
  // a capped DPR, the direct post tier and a frozen shadow map — the scene
  // there is static, so the racing pipeline's per-frame shadow pass and
  // composer are pure waste. Racing keeps the governor profile untouched.
  // Phase flips are already governor safe moments, so applying the profile
  // directly off `phase` can never land mid-stroke or mid-curve.
  const phaseProfile = phaseRenderProfile(appliedQuality, governorDevice, phase);
  const canvasDpr = effectivePhaseDpr(appliedQuality, governorDevice, phase, devicePixelRatio);
  const postTier = phaseProfile.postTier;

  // 3D TV Broadcast Replay states
  const isReplaying = useGameStore((s) => s.isReplaying);
  const [isReplayPaused, setIsReplayPaused] = useState(false);
  const [isRacePaused, setIsRacePaused] = useState(false);
  const isRacePausedRef = useRef(false);
  const pauseStartedAtRef = useRef(0);
  // Guided first-run tutorial (Fase 2): 2 steps during the first drawing
  // phase. The drawrace_f1_tutorial_seen_v1 flag is marked ONLY when the
  // first lap is completed or the player explicitly skips — never at the
  // first stroke (the old one-liner vanished forever there), and if the
  // first stroke is erased by an error the help comes back to step 1.
  const [tutorialStep, setTutorialStep] = useState<GuidedTutorialStep>(() =>
    initialGuidedStep(tutorialSeen())
  );
  const applyTutorialEvent = (event: GuidedTutorialEvent) => {
    setTutorialStep((prev) => {
      const next = advanceGuidedTutorial(prev, event);
      if (next.markSeen) markTutorialSeen();
      return next.step;
    });
  };
  const segmentSnapshotsRef = useRef<{ sector: number; length: number }[]>([]);
  const [replaySpeed, setReplaySpeed] = useState<number>(1);
  const isReplayPausedRef = useRef(false);
  const replaySpeedRef = useRef(1);
  const [canvasResetKey, setCanvasResetKey] = useState(0);

  // --- Scene loading gate state (see SceneWarmupGate) ---
  // A new load starts whenever the circuit, lighting, weather or the canvas
  // itself changes: the overlay comes back and the rebuilt scene is only
  // revealed once its textures are uploaded, its shader programs are
  // compiled AND driver-ready, and complete frames have rendered after
  // that warmup — never in pieces.
  const sceneLoadKey = `${track.id}|${lightingPreset}|${weather}|${canvasResetKey}`;
  const sceneLoadKeyRef = useRef(sceneLoadKey);
  sceneLoadKeyRef.current = sceneLoadKey;
  const [sceneReady, setSceneReady] = useState(false);
  const [sceneBuilt, setSceneBuilt] = useState(false);
  const [sceneWarmed, setSceneWarmed] = useState(false);
  useEffect(() => {
    setSceneReady(false);
    setSceneBuilt(false);
    setSceneWarmed(false);
  }, [sceneLoadKey]);
  const handleSceneReady = useCallback((key: string) => {
    if (key === sceneLoadKeyRef.current) setSceneReady(true);
  }, []);
  const handleSceneWarmed = useCallback((key: string) => {
    if (key === sceneLoadKeyRef.current) setSceneWarmed(true);
  }, []);
  // Overlay stays mounted briefly after readiness so it can fade out instead
  // of vanishing in one frame.
  const [showLoadOverlay, setShowLoadOverlay] = useState(true);
  useEffect(() => {
    if (!sceneReady) {
      setShowLoadOverlay(true);
      return;
    }
    const t = setTimeout(() => setShowLoadOverlay(false), 420);
    return () => clearTimeout(t);
  }, [sceneReady]);

  // Governor safe moments (Fase 6): apply a pending quality target when the
  // loading gate is up (scene not ready yet) or when the phase flips. Lap
  // boundaries (simulation loop) and stroke ends (pointer up) call
  // applyPendingQuality directly.
  useEffect(() => {
    applyPendingQuality();
  }, [phase, sceneReady, applyPendingQuality]);

  const svgTrackGroupRef = useRef<SVGGElement>(null);
  const raceSessionIdRef = useRef(0);
  const activePointerIdRef = useRef<number | null>(null);
  const drawingSegmentIdxRef = useRef<number | undefined>(undefined);
  const lastBarrierClampHapticRef = useRef<number>(0);

  // Automatically detect screen portrait vs landscape on Android & iPhone (including iOS Safari orientationchange delay)
  useEffect(() => {
    let orientTimer: ReturnType<typeof setTimeout> | null = null;
    const updateOrientation = () => {
      const mobile = window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 768;
      setIsMobileDevice(mobile);
      if (manualOrientationOverride !== null) {
        setIsPortraitTrack(manualOrientationOverride);
      } else {
        setIsPortraitTrack(window.innerHeight > window.innerWidth * 1.04);
      }
    };
    const handleOrientChange = () => {
      updateOrientation();
      if (orientTimer) clearTimeout(orientTimer);
      orientTimer = setTimeout(updateOrientation, 140);
    };
    updateOrientation();
    window.addEventListener('resize', updateOrientation);
    window.addEventListener('orientationchange', handleOrientChange);
    return () => {
      if (orientTimer) clearTimeout(orientTimer);
      window.removeEventListener('resize', updateOrientation);
      window.removeEventListener('orientationchange', handleOrientChange);
    };
  }, [manualOrientationOverride]);

  // Escape keylistener for virtual fullscreen mode
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isVirtualFullscreen) {
        setIsVirtualFullscreen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isVirtualFullscreen]);

  // Auto-dismiss drawing error toast after 3.5 seconds so it never permanently blocks the track
  useEffect(() => {
    if (!drawingError) return;
    const timer = setTimeout(() => setDrawingError(null), 3500);
    return () => clearTimeout(timer);
  }, [drawingError]);

  // Auto-dismiss positive per-lap saved notice after 2.6 seconds
  useEffect(() => {
    if (!lapSavedNotice) return;
    const timer = setTimeout(() => setLapSavedNotice(null), 2600);
    return () => clearTimeout(timer);
  }, [lapSavedNotice]);

  // Android & iPhone lifecycle: suspend Web Audio & pause delta spikes when app moves to background
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.hidden) {
        audio.suspendForBackground();
      } else {
        lastFrameTimeRef.current = performance.now();
        audio.resumeFromBackground();
      }
    };
    const handlePageHide = () => audio.suspendForBackground();
    const handlePageShow = () => {
      lastFrameTimeRef.current = performance.now();
      audio.resumeFromBackground();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, []);

  // Core drawing vectors & synchronous multi-lap refs (prevents stale closures in pointerMove)
  const [drawnPoints, setDrawnPoints] = useState<Point[]>([]);
  const drawnPointsRef = useRef<Point[]>([]);
  const drawingSectorProgressRef = useRef<number>(0);
  const drawingLapsCompletedRef = useRef<Point[][]>([]);
  const justSavedLapInMoveRef = useRef<boolean>(false);

  // Simulation HUD reactive state (throttled ~15Hz; 3D WebGL & 2D Overlay read directly from refs at 60/120fps)
  const [activeCars, setActiveCars] = useState<RaceCarState[]>([]);

  // Simulation refs for zero-lag 60/120fps WebGL & 2D overlay canvas synchronization
  const carsStateRef = useRef<RaceCarState[]>([]);
  const projectedCarsRef = useRef<ProjectedCarScreenPoint[]>([]);
  const onOverlayFrameRef = useRef<(() => void) | null>(null);
  const lastHudLapSumRef = useRef<number>(-1);
  const lastHudFinishCountRef = useRef<number>(-1);
  const racePathsRef = useRef<Record<string, Point[]>>({});
  const raceLapPathsRef = useRef<Record<string, Point[][]>>({});
  const flyingPathsRef = useRef<Record<string, Point[]>>({});
  const particlesRef = useRef<Particle[]>([]);
  const skidmarksRef = useRef<SkidmarkPoint[]>([]);
  const animationFrameRef = useRef<number | null>(null);
  const raceStartTimeRef = useRef<number>(0);
  const lastFrameTimeRef = useRef<number>(0);
  const isRacingRef = useRef<boolean>(false);
  const simulationTickRef = useRef<number>(0);
  const telemetrySamplesRef = useRef<Record<string, TelemetrySample[]>>({});
  const finishCountdownTimerRef = useRef<any>(null);

  const activePlayer = players[activePlayerIndex];
  const gridPos = track.startGrid[activePlayerIndex] || track.startGrid[0];
  const allPlayersReady =
    players.length > 0 &&
    players.every((p) => p.isAI || (p.lapPaths?.length || 0) >= totalLaps);
  const activePlayerSavedLaps = activePlayer?.lapPaths || [];
  const activeDrawingLapNumber =
    redrawLapTarget !== null
      ? redrawLapTarget + 1
      : Math.min(totalLaps, activePlayerSavedLaps.length + 1);
  const isDrawingBlockedByReady = allPlayersReady && redrawLapTarget === null;

  // Guided tutorial completion / reappearance (Fase 2). A lap saved by ANY
  // human player completes the tutorial (marks the flag seen). If the player
  // is back on step 2 with an empty canvas and no lap saved — their stroke
  // was erased by an error or an undo — the help returns to step 1.
  const anyHumanLapSaved = players.some((p) => !p.isAI && (p.lapPaths?.length || 0) > 0);
  useEffect(() => {
    if (tutorialStep !== 'done' && anyHumanLapSaved) {
      applyTutorialEvent('lapCompleted');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tutorialStep, anyHumanLapSaved]);
  useEffect(() => {
    if (
      phase === 'drawing' &&
      tutorialStep === 'sectors' &&
      !isDrawing &&
      !hasDrawnPoints &&
      !anyHumanLapSaved
    ) {
      applyTutorialEvent('strokeErased');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, tutorialStep, isDrawing, hasDrawnPoints, anyHumanLapSaved]);

  // Compute exact start anchor for the current lap being drawn (gridPos for V1, or previous lap's finish exit for V2..N)
  const midStartLine = {
    x: (track.startLine.p1.x + track.startLine.p2.x) * 0.5,
    y: (track.startLine.p1.y + track.startLine.p2.y) * 0.5
  };
  const prevLapForAnchor =
    activeDrawingLapNumber > 1 ? activePlayerSavedLaps[activeDrawingLapNumber - 2] : undefined;
  const currentStartAnchor =
    activeDrawingLapNumber === 1 || !prevLapForAnchor || prevLapForAnchor.length === 0
      ? { x: gridPos.x, y: gridPos.y, angle: gridPos.angle }
      : {
          x: prevLapForAnchor[prevLapForAnchor.length - 1].x,
          y: prevLapForAnchor[prevLapForAnchor.length - 1].y,
          angle: gridPos.angle
        };

  const usePortraitLayout = isVirtualFullscreen && isPortraitTrack;

  const getSegmentSafetyColor = (status: SegmentSafetyInfo['status']) => {
    switch (status) {
      case 'danger_overspeed':
        return '#f43f5e'; // Rose Red - Penalty! Too fast in corner!
      case 'warning_drift':
        return '#f59e0b'; // Amber - At grip limit (drift)
      case 'optimal_straight':
        return '#06b6d4'; // Cyan - Full throttle straight!
      case 'safe_corner':
        return '#10b981'; // Emerald Green - Good cornering speed!
      case 'slow_straight':
      default:
        return '#38bdf8'; // Sky Blue - Slow on straight
    }
  };

  // Mensajes tácticos en vivo: icono Lucide + texto (Fase 5, sin emoji como icono)
  const getLiveTacticalMessage = (
    status: SegmentSafetyInfo['status'],
    speed: number,
    maxSafe: number | null
  ): { icon: 'danger' | 'drift' | 'rocket' | 'idea' | 'ok'; text: string } => {
    const kmh = Math.round(speed * F1_KMH_FACTOR);
    const limitKmh = maxSafe ? Math.round(maxSafe * F1_KMH_FACTOR) : 315;
    switch (status) {
      case 'danger_overspeed':
        return { icon: 'danger', text: `¡EXCESO EN CURVA! (${kmh} > Máx ${limitKmh} km/h) · Penaliza` };
      case 'warning_drift':
        return { icon: 'drift', text: `CURVA AL LÍMITE (${kmh} / ${limitKmh} km/h) · Derrape` };
      case 'optimal_straight':
        return { icon: 'rocket', text: `¡RECTA A FONDO! (${kmh} km/h)` };
      case 'slow_straight':
        return { icon: 'idea', text: `RECTA: ¡TRAZA MÁS RÁPIDO! (${kmh} km/h)` };
      case 'safe_corner':
      default:
        return { icon: 'ok', text: `CURVA CONTROLADA (${kmh} / Máx ${limitKmh} km/h)` };
    }
  };

  const TacticalIcon = ({ icon, className }: { icon: string; className?: string }) => {
    switch (icon) {
      case 'danger':
        return <AlertTriangle className={className} />;
      case 'drift':
        return <Zap className={className} />;
      case 'rocket':
        return <Rocket className={className} />;
      case 'idea':
        return <Lightbulb className={className} />;
      default:
        return <CheckCircle2 className={className} />;
    }
  };

  // Convert pointer event to exact 800x500 track coordinates (automatically inverting 90° rotation when in portrait mode!)
  const getSvgPointFromEvent = (e: React.PointerEvent<SVGSVGElement>): { x: number; y: number } => {
    const svg = e.currentTarget;
    const targetGroup = svgTrackGroupRef.current || svg;
    const ctm = targetGroup.getScreenCTM();
    if (ctm) {
      const pt = svg.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      const transformed = pt.matrixTransform(ctm.inverse());
      return {
        x: Math.max(0, Math.min(track.width, transformed.x)),
        y: Math.max(0, Math.min(track.height, transformed.y))
      };
    }
    const rect = svg.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(track.width, ((e.clientX - rect.left) / rect.width) * track.width)),
      y: Math.max(0, Math.min(track.height, ((e.clientY - rect.top) / rect.height) * track.height))
    };
  };

  // Countdown and Racing loop hooks
  useEffect(() => {
    if (phase === 'racing') {
      const humanPlayer = players.find((p) => !p.isAI) || players[0];
      setFocusedPlayerId(humanPlayer?.id || null);
      startRaceCountdown();
    }
    return () => {
      raceSessionIdRef.current++;
      isRacingRef.current = false;
      if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current);
      if (finishCountdownTimerRef.current) clearTimeout(finishCountdownTimerRef.current);
      if (lapBannerTimerRef.current) clearTimeout(lapBannerTimerRef.current);
      audio.stopAll();
    };
  }, [phase, track, players]);

  const toggleRacePause = () => {
    if (phase !== 'racing' || useGameStore.getState().isReplaying) return;
    if (!isRacePausedRef.current) {
      isRacePausedRef.current = true;
      pauseStartedAtRef.current = performance.now();
      setIsRacePaused(true);
      audio.stopAll();
      haptics.lightTap();
    } else {
      // Shift every race clock by the paused duration so times stay honest.
      const pausedMs = performance.now() - pauseStartedAtRef.current;
      raceStartTimeRef.current += pausedMs;
      carsStateRef.current.forEach((c) => {
        c.lapStartTime += pausedMs;
      });
      isRacePausedRef.current = false;
      setIsRacePaused(false);
      players.forEach((p) => audio.startEngine(p.id));
      haptics.lightTap();
    }
  };

  // Undo the last segment of the stroke being drawn (segments are fixed as
  // each checkpoint gate is crossed). Dibujo indulgente: la lógica pura de
  // forgivingDraw garantiza que nunca se borra más que el último tramo —
  // antes del primer checkpoint recorta por distancia en vez de volver a
  // la foto inicial de 1 punto.
  const handleUndoSegment = () => {
    const current = drawnPointsRef.current;
    if (current.length <= 1) return;
    const result = undoLastSegment(current, segmentSnapshotsRef.current);
    if (!result.changed) return;
    const truncated = current.slice(0, result.keepLength);
    segmentSnapshotsRef.current = result.snapshots;
    drawnPointsRef.current = truncated;
    setDrawnPoints([...truncated]);
    drawingSectorProgressRef.current = result.sector;
    setDrawingSectorProgress(result.sector);
    setHasDrawnPoints(truncated.length > 1);
    setActiveSpeed(null);
    setDrawingError(null);
    setStrokeError(null);
    haptics.lightTap();
    audio.playBeep(300, 0.06, 'sine');
  };

  const startRaceCountdown = async () => {
    const sessionId = ++raceSessionIdRef.current;
    isRacingRef.current = false;
    audio.stopAll();
    simulationTickRef.current = 0;
    telemetrySamplesRef.current = {};
    racePathsRef.current = {};
    raceLapPathsRef.current = {};
    flyingPathsRef.current = {};
    setPaceMode('balanced');
    paceModeRef.current = 'balanced';
    setLapBannerText(null);
    if (finishCountdownTimerRef.current) clearTimeout(finishCountdownTimerRef.current);
    if (lapBannerTimerRef.current) clearTimeout(lapBannerTimerRef.current);

    const activeTotalLaps = Math.max(1, useGameStore.getState().totalLaps);

    players.forEach((p, idx) => {
      if (p.isAI) {
        // Generate or reuse distinct saved AI racing lines for EVERY lap (so Replay & TelemetryLab match 100%)
        let aiLapPaths: Point[][] =
          p.lapPaths && p.lapPaths.length >= activeTotalLaps ? p.lapPaths.slice(0, activeTotalLaps) : [];

        if (aiLapPaths.length < activeTotalLaps) {
          aiLapPaths = [];
          for (let lapIdx = 0; lapIdx < activeTotalLaps; lapIdx++) {
            const rawAi = generateAIPath(
              track,
              320,
              p.aiArchetype || 'apex_master',
              (idx + lapIdx * 2) % 4
            );
            const smoothedAi = resampleAndSmoothPath(rawAi, 5);
            if (lapIdx > 0) {
              const prevLap = aiLapPaths[lapIdx - 1];
              const exitSpd = Math.max(6.2, prevLap[prevLap.length - 3]?.speed || 6.5);
              aiLapPaths.push(
                smoothedAi.map((pt, ptIdx) =>
                  ptIdx < 16
                    ? {
                        ...pt,
                        speed: Math.max(
                          pt.speed,
                          exitSpd * (1 - (ptIdx / 24)) + pt.speed * (ptIdx / 24)
                        )
                      }
                    : pt
                )
              );
            } else {
              aiLapPaths.push(smoothedAi);
            }
          }
          useGameStore.getState().setPlayerLapPaths(p.id, aiLapPaths);
        }

        raceLapPathsRef.current[p.id] = aiLapPaths;
        racePathsRef.current[p.id] = aiLapPaths[0] || [];
        flyingPathsRef.current[p.id] = aiLapPaths[1] || aiLapPaths[0] || [];
      } else {
        // Human player: use each individual saved lap path verbatim!
        const rawLaps: Point[][] =
          p.lapPaths && p.lapPaths.length > 0
            ? p.lapPaths
            : p.drawnPath.length > 0
              ? [p.drawnPath]
              : [];

        const processedLaps: Point[][] = [];
        for (let lapIdx = 0; lapIdx < activeTotalLaps; lapIdx++) {
          const sourceLap = rawLaps[lapIdx] || rawLaps[rawLaps.length - 1] || [];
          const smoothed = resampleAndSmoothPath(sourceLap, 5);
          if (lapIdx > 0 && smoothed.length > 4) {
            // Preserve 100% of the player's Lap N line & corner speeds; only smooth initial 10 points if finger was lifted between laps
            const prevLap = processedLaps[lapIdx - 1] || smoothed;
            const prevExitSpeed = Math.max(
              5.4,
              prevLap[Math.max(0, prevLap.length - 4)]?.speed || 6.0
            );
            processedLaps.push(
              smoothed.map((pt, ptIdx) => {
                if (ptIdx < 10) {
                  const blend = ptIdx / 10;
                  const carryover = prevExitSpeed * (1 - blend * 0.45) + pt.speed * (blend * 0.45);
                  return { ...pt, speed: Math.max(pt.speed, carryover) };
                }
                return pt;
              })
            );
          } else {
            processedLaps.push(smoothed);
          }
        }

        raceLapPathsRef.current[p.id] = processedLaps;
        racePathsRef.current[p.id] = processedLaps[0] || [];
        flyingPathsRef.current[p.id] = processedLaps[1] || processedLaps[0] || [];
      }
    });

    const initialCars: RaceCarState[] = players.map((p, idx) => {
      const grid = track.startGrid[idx] || track.startGrid[0];
      const rPath = racePathsRef.current[p.id] || [];
      return {
        playerId: p.id,
        x: grid.x,
        y: grid.y,
        vx: 0,
        vy: 0,
        angle: grid.angle,
        targetIndex: 0,
        isDrifting: false,
        driftAngle: 0,
        offTrack: false,
        finished: rPath.length === 0,
        disqualified: false,
        timeFinished: null,
        checkpointPassed: -1,
        lap: 1,
        bounceCooldown: 0,
        slipstreamActive: false,
        lapStartTime: 0,
        lapTimes: [],
        bestLapTime: null,
        tireHealth: 100,
        ersBattery: 100,
        drsActive: false,
        angularVelocity: 0,
        steerAngle: 0,
        slipAngle: 0,
        longitudinalG: 0,
        lateralG: 0,
        throttle: 0,
        brake: 0,
        damageFront: 0,
        damageRear: 0,
        damageLeft: 0,
        damageRight: 0,
        chassisHealth: 100,
        lastImpactSeverity: 0,
        trackSegmentIdx: getTrackSurfaceInfo(grid, track).segmentIdx
      };
    });

    carsStateRef.current = initialCars;
    particlesRef.current = [];
    skidmarksRef.current = [];
    lastHudLapSumRef.current = -1;
    lastHudFinishCountRef.current = -1;
    setActiveCars([...initialCars]);

    const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const isReplayActive = useGameStore.getState().isReplaying;

    if (!isReplayActive) {
      for (let count = 3; count > 0; count--) {
        if (raceSessionIdRef.current !== sessionId) return;
        setCountdownValue(count.toString());
        audio.playCountdownTick();
        haptics.countdownTick();
        await delay(750);
        if (raceSessionIdRef.current !== sessionId) return;
      }

      if (raceSessionIdRef.current !== sessionId) return;
      setCountdownValue('¡YA!');
      audio.playCountdownGo();
      haptics.countdownGo();
      setTimeout(() => {
        if (raceSessionIdRef.current === sessionId) {
          setCountdownValue(null);
        }
      }, 650);
    } else {
      setCountdownValue(null);
    }

    if (raceSessionIdRef.current !== sessionId) return;

    const now = performance.now();
    raceStartTimeRef.current = now;
    lastFrameTimeRef.current = now;
    carsStateRef.current.forEach((c) => {
      c.lapStartTime = now;
    });
    isRacingRef.current = true;

    players.forEach((p) => {
      audio.startEngine(p.id);
    });

    runSimulationLoop();
  };

  const runSimulationLoop = () => {
    if (!isRacingRef.current) return;
    if (isRacePausedRef.current && useGameStore.getState().phase !== 'racing') {
      isRacePausedRef.current = false;
      setIsRacePaused(false);
    }

    const now = performance.now();
    const dtMs = now - lastFrameTimeRef.current;
    lastFrameTimeRef.current = now;

    // Adaptive 60 FPS Quality Governor: track rolling frame-time EMA and auto-scale particle/rain density & shadow resolution
    if (dtMs > 4 && dtMs < 120) {
      smoothFrameMsRef.current = smoothFrameMsRef.current * 0.92 + dtMs * 0.08;
      if (smoothFrameMsRef.current > 21.0) {
        qualityScaleRef.current = Math.max(0.5, qualityScaleRef.current - 0.02);
        // NOTE (2026-12-26): the governor used to also drop the shadow map
        // 2048→1024 mid-race, which recreated the shadow map live and made the
        // scene visibly "jump". Shadow size is now fixed up-front per device
        // (see adaptiveShadowSize initial state); the governor only scales
        // particle/rain density, which changes gradually and invisibly.
      } else if (smoothFrameMsRef.current < 17.5) {
        qualityScaleRef.current = Math.min(1.0, qualityScaleRef.current + 0.01);
      }
    }

    // Allow freezing 3D replay at any frame while still rotating/switching cameras!
    if (useGameStore.getState().isReplaying && isReplayPausedRef.current) {
      animationFrameRef.current = requestAnimationFrame(runSimulationLoop);
      return;
    }

    // User pause: freeze physics and keep the frame clock honest.
    if (isRacePausedRef.current && !useGameStore.getState().isReplaying) {
      lastFrameTimeRef.current = now;
      animationFrameRef.current = requestAnimationFrame(runSimulationLoop);
      return;
    }

    const speedMult = useGameStore.getState().isReplaying ? replaySpeedRef.current : 1;
    const dtFactor = Math.max(0.1, Math.min(3.5, (dtMs / 16.667) * speedMult));

    simulationTickRef.current++;
    updateSimulationPhysics(dtFactor, now);

    // Sync React HUD leaderboard/speedometer at ~15Hz (or immediately on lap/finish change)
    // while WebGL Car3D, CameraDirector, SmokeParticles, Skidmarks3D & 2D Overlay render at full 60/120fps directly from refs!
    const finishedCount = carsStateRef.current.filter((c) => c.finished).length;
    let lapSum = 0;
    for (let i = 0; i < carsStateRef.current.length; i++) {
      lapSum += carsStateRef.current[i].lap || 1;
    }
    // Governor safe moment (Fase 6): a lap boundary is a natural cut — apply
    // any pending DPR/post target here instead of mid-lap.
    if (lapSum !== lastHudLapSumRef.current) {
      applyPendingQualityRef.current();
    }
    if (
      simulationTickRef.current % 4 === 0 ||
      lapSum !== lastHudLapSumRef.current ||
      finishedCount !== lastHudFinishCountRef.current
    ) {
      lastHudLapSumRef.current = lapSum;
      lastHudFinishCountRef.current = finishedCount;
      setActiveCars([...carsStateRef.current]);
    }

    const elapsed = now - raceStartTimeRef.current;

    if (finishedCount >= Math.min(2, players.length) && !finishCountdownTimerRef.current) {
      finishCountdownTimerRef.current = setTimeout(() => {
        carsStateRef.current.forEach((c) => {
          if (!c.finished && !c.disqualified) {
            c.finished = true;
            c.timeFinished = c.timeFinished || performance.now() - raceStartTimeRef.current;
          }
        });
      }, 4500);
    }

    const activeTotalLaps = Math.max(1, useGameStore.getState().totalLaps);
    const maxRaceTimeoutMs = 32000 * activeTotalLaps;

    if (elapsed > maxRaceTimeoutMs) {
      carsStateRef.current.forEach((c) => {
        if (!c.finished && !c.disqualified) {
          c.finished = true;
          c.timeFinished = c.timeFinished || elapsed;
        }
      });
    }

    const allDone = carsStateRef.current.every((c) => c.finished || c.disqualified);
    if (allDone) {
      isRacingRef.current = false;
      if (finishCountdownTimerRef.current) clearTimeout(finishCountdownTimerRef.current);
      audio.stopAll();

      // If in 3D TV Replay mode, loop the replay seamlessly after 1.5s without overwriting official race results
      if (useGameStore.getState().isReplaying) {
        finishCountdownTimerRef.current = setTimeout(() => {
          if (useGameStore.getState().isReplaying) {
            startRaceCountdown();
          }
        }, 1400);
        return;
      }

      audio.playVictoryJingle();

      const telemetryMap: Record<string, PlayerTelemetry> = {};
      players.forEach((p) => {
        const evalMetrics = computeTelemetryEvaluation(p.drawnPath, track);
        const samples = telemetrySamplesRef.current[p.id] || [];
        telemetryMap[p.id] = {
          playerId: p.id,
          playerName: p.name,
          color: p.color || carStats[p.carType].color,
          carType: p.carType,
          samples,
          apexScore: evalMetrics.apexScore,
          smoothnessScore: evalMetrics.smoothnessScore,
          avgSpeed: evalMetrics.apexScore ? evalMetrics.avgSpeed : 4.2,
          maxSpeed: evalMetrics.maxSpeed,
          maxLateralG: evalMetrics.maxLateralG
        };
      });

      useGameStore.getState().setTelemetries(telemetryMap);

      const finalResults: RaceResultItem[] = carsStateRef.current.map((c) => {
        const pTel = telemetryMap[c.playerId];
        const totalMs = Math.round(c.timeFinished || 999999);
        const recordedLaps =
          c.lapTimes && c.lapTimes.length > 0
            ? c.lapTimes.map((lt) => Math.round(lt))
            : [Math.round(totalMs / activeTotalLaps)];
        const bestLapMs = c.bestLapTime
          ? Math.round(c.bestLapTime)
          : Math.min(...recordedLaps);
        return {
          playerId: c.playerId,
          finished: c.finished,
          time: totalMs,
          disqualified: c.disqualified,
          telemetry: pTel?.samples,
          performanceScore: pTel ? Math.round((pTel.apexScore + pTel.smoothnessScore) / 2) : 82,
          lapTimes: recordedLaps,
          bestLap: bestLapMs,
          totalLaps: activeTotalLaps,
          chassisHealth: Math.round(c.chassisHealth ?? 100)
        };
      });

      onRaceFinished(finalResults);
      return;
    }

    animationFrameRef.current = requestAnimationFrame(runSimulationLoop);
  };

  const updateSimulationPhysics = (dtFactor: number, now: number) => {
    const cars = carsStateRef.current;
    const active_particles = particlesRef.current;
    const active_skidmarks = skidmarksRef.current;
    const tick = simulationTickRef.current;

    cars.forEach((car, carIdx) => {
      if (car.finished || car.disqualified) {
        audio.stopEngine(car.playerId);
        audio.stopScreech(car.playerId);
        return;
      }

      const player = players.find((p) => p.id === car.playerId)!;
      const path = racePathsRef.current[car.playerId] || [];

      if (path.length < 2) {
        car.disqualified = true;
        return;
      }

      const stats = carStats[player.carType];
      const isHumanDriver = !player.isAI;
      const activeStrategy: PaceStrategyMode = isHumanDriver ? paceModeRef.current : 'balanced';

      const oldX = car.x;
      const oldY = car.y;
      const prevCooldown = car.bounceCooldown;

      // 1. Sub-stepped Rigid-Body Newtonian Vehicle Physics (Ackermann, Pacejka Friction Circle, Downforce & Drag)
      const phys = stepVehiclePhysics(
        car,
        path,
        stats,
        track,
        cars,
        carIdx,
        activeStrategy,
        dtFactor
      );

      const newSpeed = phys.newSpeed;
      const isDriftingNow = phys.isDrifting;
      const isOverspeedWide = phys.isOverspeedWide;
      const slipstreamActive = phys.slipstreamActive;
      const centrifugalForce = phys.centrifugalForce;

      // 1B. Realistic Tecpro Barrier Impact Audio, Haptics & 3D Carbon-Fiber + Painted Livery Debris Explosion
      if (phys.hitBarrier && phys.impactSeverity > 0.06) {
        const impX = car.lastImpactPos?.x ?? car.x;
        const impY = car.lastImpactPos?.y ?? car.y;
        const carLiveryColor = player.color || stats.color;
        const sev = phys.impactSeverity;

        if (prevCooldown < 4) {
          audio.playCrash(sev);
          if (car.playerId === (focusedPlayerId || players[0]?.id)) {
            haptics.collisionImpact();
          }
        }

        // Spawn 3D tumbling carbon-fiber & painted bodywork debris shards
        const shardCount = prevCooldown < 4 ? Math.min(14, Math.max(3, Math.round(sev * 16))) : 1;
        for (let d = 0; d < shardCount; d++) {
          const ejectAngle = Math.random() * Math.PI * 2;
          const ejectSpd = (0.8 + Math.random() * 2.8) * (0.45 + sev * 0.85);
          active_particles.push({
            x: impX + (Math.random() - 0.5) * 3.5,
            y: impY + (Math.random() - 0.5) * 3.5,
            z: 0.75 + Math.random() * 0.9,
            vx: Math.cos(ejectAngle) * ejectSpd + car.vx * 0.25,
            vy: Math.sin(ejectAngle) * ejectSpd + car.vy * 0.25,
            vz: 0.85 + Math.random() * 2.1 * (0.4 + sev),
            color: Math.random() > 0.42 ? '#111827' : carLiveryColor,
            size: 1.6 + Math.random() * 2.2 * (0.6 + sev * 0.6),
            alpha: 1.0,
            life: 0,
            maxLife: 24 + Math.random() * 20,
            kind: 'debris',
            rotX: Math.random() * Math.PI,
            rotY: Math.random() * Math.PI,
            rotZ: Math.random() * Math.PI,
            vRotX: (Math.random() - 0.5) * 0.45,
            vRotY: (Math.random() - 0.5) * 0.45,
            vRotZ: (Math.random() - 0.5) * 0.45
          });
        }

        // Shower of incandescent barrier-scrape titanium sparks
        const sparkCount = Math.min(12, Math.max(3, Math.round(sev * 14)));
        for (let s = 0; s < sparkCount; s++) {
          active_particles.push({
            x: impX + (Math.random() - 0.5) * 2.8,
            y: impY + (Math.random() - 0.5) * 2.8,
            vx: -car.vx * 0.35 + (Math.random() - 0.5) * 3.4,
            vy: -car.vy * 0.35 + (Math.random() - 0.5) * 3.4,
            color: Math.random() > 0.35 ? '#fbbf24' : '#f97316',
            size: 2.3 + Math.random() * 1.4,
            alpha: 1.0,
            life: 0,
            maxLife: 8 + Math.random() * 9,
            kind: 'spark'
          });
        }

        // Impact dust / carbon smoke puff
        active_particles.push({
          x: impX,
          y: impY,
          vx: (Math.random() - 0.5) * 1.2,
          vy: (Math.random() - 0.5) * 1.2,
          color: 'rgba(203, 213, 225, 0.72)',
          size: 5.0 + sev * 5.5,
          alpha: 0.85,
          life: 0,
          maxLife: 18 + Math.random() * 12,
          kind: 'smoke'
        });
      }

      // 2. Aerodynamic Slipstream wake particles
      if (slipstreamActive && Math.random() < 0.25) {
        active_particles.push({
          x: car.x - Math.cos(car.angle) * 9,
          y: car.y - Math.sin(car.angle) * 9,
          vx: (Math.random() - 0.5) * 0.5,
          vy: (Math.random() - 0.5) * 0.5,
          color: '#38bdf8',
          size: 2.2,
          alpha: 0.75,
          life: 0,
          maxLife: 10
        });
      }

      // 3. Real Tire Smoke & Dual Rear-Wheel Skidmarks along true chassis orientation
      if (isDriftingNow) {
        const cosA = Math.cos(car.angle);
        const sinA = Math.sin(car.angle);
        if (Math.random() < (isOverspeedWide ? 0.85 : 0.6)) {
          active_particles.push({
            x: car.x - cosA * 6.5,
            y: car.y - sinA * 6.5,
            vx: (Math.random() - 0.5) * 0.8 - car.vx * 0.08,
            vy: (Math.random() - 0.5) * 0.8 - car.vy * 0.08,
            color: car.offTrack ? '#d6c7a1' : 'rgba(226, 232, 240, 0.58)',
            size: Math.random() * 4.2 + 3.0,
            alpha: 0.74,
            life: 0,
            maxLife: Math.random() * 18 + 12
          });
        }

        const rearX = car.x - cosA * 4.0;
        const rearY = car.y - sinA * 4.0;
        active_skidmarks.push({
          x: rearX,
          y: rearY,
          z: phys.surfaceElevationZ,
          angle: car.angle,
          color: car.offTrack ? '#78350f' : '#080a0f',
          alpha: 0.48
        });

        audio.updateScreech(
          car.playerId,
          Math.min(1, isOverspeedWide ? 0.88 : Math.min(1, Math.abs(car.slipAngle ?? 0) * 3.8))
        );
      } else {
        audio.updateScreech(car.playerId, 0);
      }

      // 4. Authentic Formula 1 Titanium Skid-Block Floor Sparks at >265 km/h or riding kerbs!
      if (!car.offTrack && newSpeed > 5.75 && Math.random() < (phys.onCurbOrGrass ? 0.65 : 0.34)) {
        const sparkX = car.x - Math.cos(car.angle) * 6.2 + (Math.random() - 0.5) * 2.2;
        const sparkY = car.y - Math.sin(car.angle) * 6.2 + (Math.random() - 0.5) * 2.2;
        active_particles.push({
          x: sparkX,
          y: sparkY,
          vx: -car.vx * 0.32 + (Math.random() - 0.5) * 1.4,
          vy: -car.vy * 0.32 + (Math.random() - 0.5) * 1.4,
          color: '#fbbf24',
          size: 2.6,
          alpha: 1.0,
          life: 0,
          maxLife: 7 + Math.random() * 6
        });
      }

      // 5. Kick up warm FIA limestone gravel dust clouds whenever off-track!
      if (car.offTrack && newSpeed > 0.5 && Math.random() < 0.78 * qualityScaleRef.current) {
        active_particles.push({
          x: car.x - Math.cos(car.angle) * 5.5 + (Math.random() - 0.5) * 3.0,
          y: car.y - Math.sin(car.angle) * 5.5 + (Math.random() - 0.5) * 3.0,
          vx: (Math.random() - 0.5) * 1.4 - car.vx * 0.12,
          vy: (Math.random() - 0.5) * 1.4 - car.vy * 0.12,
          color: '#d6c7a1',
          size: Math.random() * 4.5 + 3.2,
          alpha: 0.85,
          life: 0,
          maxLife: 18 + Math.random() * 8
        });
      }

      // 6. Wet-Weather F1 Rooster-Tail Diffuser & Tire Water Spray Plumes in Rain GP
      if (
        useGameStore.getState().weather === 'rain' &&
        !car.offTrack &&
        newSpeed > 1.25 &&
        Math.random() < Math.min(0.92, (newSpeed / 7.5) * 0.88) * qualityScaleRef.current
      ) {
        const cosA = Math.cos(car.angle);
        const sinA = Math.sin(car.angle);
        const latOffset = (Math.random() - 0.5) * 3.4;
        active_particles.push({
          x: car.x - cosA * 6.8 - sinA * latOffset,
          y: car.y - sinA * 6.8 + cosA * latOffset,
          vx: -car.vx * 0.16 + (Math.random() - 0.5) * 0.9,
          vy: -car.vy * 0.16 + (Math.random() - 0.5) * 0.9,
          color: '#e0f2fe',
          size: 4.5 + Math.min(4.2, newSpeed * 0.52),
          alpha: 0.68,
          life: 0,
          maxLife: 14 + Math.random() * 10,
          kind: 'spray'
        });
      }

      const isFocusedCar = car.playerId === (focusedPlayerId || players[0]?.id);
      audio.updateEngine(car.playerId, newSpeed / 5.0, car.offTrack, phys.isBraking, isFocusedCar);

      // 9. Checkpoint & Finish Line Crossing Detection (Silent, no intrusive checkpoint beeps!)
      const nextCpIdx = car.checkpointPassed + 1;
      if (nextCpIdx < track.checkpoints.length) {
        const targetCp = track.checkpoints[nextCpIdx];
        const cpDist = distToSegment({ x: car.x, y: car.y }, targetCp.p1, targetCp.p2).dist;
        if (
          checkSegmentCrossing({ x: oldX, y: oldY }, { x: car.x, y: car.y }, targetCp) ||
          cpDist < 12
        ) {
          car.checkpointPassed = nextCpIdx;
        }
      }

      const lapProgress = path.length > 1 ? car.targetIndex / (path.length - 1) : 0;

      const crossedFinish = checkSegmentCrossing(
        { x: oldX, y: oldY },
        { x: car.x, y: car.y },
        track.startLine
      );
      if (
        (crossedFinish && (car.checkpointPassed >= track.checkpoints.length - 1 || lapProgress > 0.72)) ||
        car.targetIndex >= path.length - 2
      ) {
        const activeTotalLaps = Math.max(1, useGameStore.getState().totalLaps);
        const lapStart = car.lapStartTime || raceStartTimeRef.current;
        const completedLapMs = Math.max(1500, now - lapStart);
        car.lapTimes = [...(car.lapTimes || []), completedLapMs];
        car.bestLapTime = car.bestLapTime
          ? Math.min(car.bestLapTime, completedLapMs)
          : completedLapMs;
        car.lapStartTime = now;

        if (car.lap < activeTotalLaps) {
          // Advance to Next Lap using THAT LAP'S dedicated saved racing line!
          const finishedLapNum = car.lap;
          car.lap += 1;
          car.checkpointPassed = -1;

          const playerLapList = raceLapPathsRef.current[car.playerId];
          const nextFlyingPath =
            (playerLapList && playerLapList[car.lap - 1]) ||
            flyingPathsRef.current[car.playerId] ||
            path;
          racePathsRef.current[car.playerId] = nextFlyingPath;

          // Find closest continuation waypoint on the main straight in the first 28% of the next lap path
          const searchLimit = Math.max(6, Math.floor(nextFlyingPath.length * 0.28));
          let bestResumeIdx = 2;
          let minResumeDist = Infinity;
          for (let r = 1; r <= searchLimit; r++) {
            const d = Math.hypot(nextFlyingPath[r].x - car.x, nextFlyingPath[r].y - car.y);
            if (d < minResumeDist) {
              minResumeDist = d;
              bestResumeIdx = r;
            }
          }
          car.targetIndex = Math.min(nextFlyingPath.length - 3, bestResumeIdx + 2);

          if (car.playerId === (focusedPlayerId || players[0]?.id)) {
            const isFinalLap = car.lap === activeTotalLaps;
            const splitStr = `${(completedLapMs / 1000).toFixed(2)}s`;
            setLapBannerText(
              isFinalLap
                ? { kind: 'final', text: `¡ÚLTIMA VUELTA! (V${car.lap}/${activeTotalLaps}) · V${finishedLapNum}: ${splitStr}` }
                : { kind: 'lap', text: `VUELTA ${finishedLapNum}: ${splitStr} · VUELTA ${car.lap} / ${activeTotalLaps}` }
            );
            if (lapBannerTimerRef.current) clearTimeout(lapBannerTimerRef.current);
            lapBannerTimerRef.current = setTimeout(() => setLapBannerText(null), 2600);
          }
        } else {
          // Completed Final Lap of the Grand Prix!
          car.finished = true;
          car.timeFinished = now - raceStartTimeRef.current;
          // Finish-line confetti burst when the focused (player) car completes
          // the race — purely cosmetic, budgeted by the adaptive quality scale.
          if (car.playerId === (focusedPlayerId || players[0]?.id)) {
            active_particles.push(
              ...createConfettiBurst(car.x, car.y, qualityScaleRef.current)
            );
          }
          audio.stopEngine(car.playerId);
          audio.stopScreech(car.playerId);
          audio.playBeep(1046.5, 0.22, 'sine');
        }
      }

      // 10. Real Rigid-Body Telemetry sampling
      if (tick % 4 === 0) {
        if (!telemetrySamplesRef.current[car.playerId]) {
          telemetrySamplesRef.current[car.playerId] = [];
        }
        const latG = Math.min(4.8, Math.abs(car.lateralG ?? centrifugalForce * 2.2));
        telemetrySamplesRef.current[car.playerId].push({
          timestamp: Math.round(now - raceStartTimeRef.current),
          x: Math.round(car.x),
          y: Math.round(car.y),
          speed: Number(newSpeed.toFixed(2)),
          lateralG: Number(latG.toFixed(2)),
          longitudinalG: Number((car.longitudinalG ?? 0).toFixed(2)),
          isDrifting: isDriftingNow,
          slipstreamActive,
          distToCenterline: Math.round(phys.distFromCenter),
          lapProgress: Number(Math.min(1, lapProgress).toFixed(3))
        });
      }
    });

    // Symmetric Momentum-Conserving Car-to-Car Rigid-Body Collisions with 3D Carbon Debris & Audio
    resolveCarCollisions(cars, (sx, sy, sev = 0.55) => {
      audio.playCrash(sev);
      haptics.collisionImpact();

      const shardCount = Math.min(12, Math.max(4, Math.round(sev * 14)));
      for (let d = 0; d < shardCount; d++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = (1.1 + Math.random() * 2.6) * (0.5 + sev * 0.7);
        const randomPlayer = players[d % players.length];
        const shardColor =
          Math.random() > 0.45
            ? '#111827'
            : randomPlayer?.color || '#ef4444';
        active_particles.push({
          x: sx + (Math.random() - 0.5) * 3.0,
          y: sy + (Math.random() - 0.5) * 3.0,
          z: 0.85 + Math.random() * 0.9,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          vz: 1.0 + Math.random() * 2.2,
          color: shardColor,
          size: 1.7 + Math.random() * 2.0,
          alpha: 1.0,
          life: 0,
          maxLife: 24 + Math.random() * 18,
          kind: 'debris',
          rotX: Math.random() * Math.PI,
          rotY: Math.random() * Math.PI,
          rotZ: Math.random() * Math.PI,
          vRotX: (Math.random() - 0.5) * 0.5,
          vRotY: (Math.random() - 0.5) * 0.5,
          vRotZ: (Math.random() - 0.5) * 0.5
        });
      }

      for (let sp = 0; sp < 8; sp++) {
        active_particles.push({
          x: sx,
          y: sy,
          vx: (Math.random() - 0.5) * 3.6,
          vy: (Math.random() - 0.5) * 3.6,
          color: sp % 2 === 0 ? '#fbbf24' : '#f97316',
          size: 2.5,
          alpha: 1,
          life: 0,
          maxLife: 11,
          kind: 'spark'
        });
      }
    }, track);

    for (let i = active_particles.length - 1; i >= 0; i--) {
      const p = active_particles[i];
      p.x += p.vx * dtFactor;
      p.y += p.vy * dtFactor;
      if (p.kind === 'debris') {
        p.z = (p.z ?? 0.9) + (p.vz ?? 0) * dtFactor * 0.25;
        p.vz = (p.vz ?? 0) - 0.19 * dtFactor;
        if (p.z < 0.26) {
          p.z = 0.26;
          p.vz = -Math.abs(p.vz ?? 0) * 0.44;
          p.vx *= 0.80;
          p.vy *= 0.80;
          p.vRotX = (p.vRotX ?? 0) * 0.78;
          p.vRotY = (p.vRotY ?? 0) * 0.78;
          p.vRotZ = (p.vRotZ ?? 0) * 0.78;
        }
        p.rotX = (p.rotX ?? 0) + (p.vRotX ?? 0) * dtFactor;
        p.rotY = (p.rotY ?? 0) + (p.vRotY ?? 0) * dtFactor;
        p.rotZ = (p.rotZ ?? 0) + (p.vRotZ ?? 0) * dtFactor;
      } else if (p.kind === 'confetti') {
        stepConfettiParticle(p, dtFactor);
      }
      p.life += dtFactor;
      p.alpha = Math.max(0, 1 - p.life / p.maxLife);
      if (p.life >= p.maxLife) {
        active_particles.splice(i, 1);
      }
    }

    while (active_skidmarks.length > 580) {
      active_skidmarks.shift();
    }
  };

  // --- MULTI-LAP DRAWING GESTURE HANDLERS (Supports BOTH Continuous Dragging & Lap-by-Lap Drawing!) ---
  const buildFinalizedLapPath = (rawPoints: Point[], drawVec: { x: number; y: number }): Point[] => {
    const trimmedPath = [...rawPoints];
    const lastFinishPt = trimmedPath[trimmedPath.length - 1];
    const dirLen = Math.hypot(drawVec.x, drawVec.y) || 1;
    const ux = drawVec.x / dirLen;
    const uy = drawVec.y / dirLen;
    trimmedPath.push({
      x: lastFinishPt.x + ux * 28,
      y: lastFinishPt.y + uy * 28,
      t: lastFinishPt.t + 18,
      speed: Math.max(4.2, lastFinishPt.speed)
    });
    return resampleAndSmoothPath(trimmedPath, 5);
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (phase !== 'drawing' || !activePlayer || isDrawingBlockedByReady) return;
    if (activePointerIdRef.current !== null && activePointerIdRef.current !== e.pointerId) return;

    audio.unlockForMobile();
    const { x, y } = getSvgPointFromEvent(e);

    // Forgiving start zone: on Lap 1 touch near car on grid; on Lap 2..N touch near previous exit, finish line, or grid!
    const distAnchor = Math.hypot(x - currentStartAnchor.x, y - currentStartAnchor.y);
    const distGrid = Math.hypot(x - gridPos.x, y - gridPos.y);
    const distFinishMid = Math.hypot(x - midStartLine.x, y - midStartLine.y);
    const startDist =
      activeDrawingLapNumber === 1
        ? distGrid
        : Math.min(distAnchor, distFinishMid, distGrid);
    const maxStartDist = e.pointerType === 'touch' ? 105 : 80;

    // Dibujo indulgente: si hay un trazo conservado en pantalla (p. ej. tras
    // un error al soltar), tocar cerca de su final REANUDA el dibujo desde
    // ahí; tocar en otro sitio no lo descarta — solo el botón Borrar o
    // completar la vuelta lo retira.
    const preservedPoints = drawnPointsRef.current;
    if (preservedPoints.length > 1) {
      const lastPt = preservedPoints[preservedPoints.length - 1];
      const distTip = Math.hypot(x - lastPt.x, y - lastPt.y);
      if (distTip > maxStartDist) {
        setDrawingError(
          'Tienes un trazo guardado en pantalla: sigue dibujando desde su final, deshaz el último tramo o pulsa Borrar para empezar de cero.'
        );
        audio.playBeep(220, 0.12, 'square');
        haptics.errorBuzz();
        return;
      }
      activePointerIdRef.current = e.pointerId;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore pointer capture error
      }
      setShowGuide(false);
      setDrawingError(null);
      setStrokeError(null);
      setIsDrawing(true);
      drawingLapsCompletedRef.current = [...(activePlayer.lapPaths || [])];
      justSavedLapInMoveRef.current = false;
      drawingSegmentIdxRef.current = getTrackSurfaceInfo(lastPt, track).segmentIdx;
      setActiveSpeed(lastPt.speed);
      haptics.lightTap();
      audio.playBeep(523.25, 0.07, 'sine');
      return;
    }

    if (startDist > maxStartDist) {
      setDrawingError(
        activeDrawingLapNumber === 1
          ? 'Empieza a arrastrar desde tu coche parpadeante en la salida.'
          : `Empieza la Vuelta ${activeDrawingLapNumber}/${totalLaps} desde el marcador en la línea de meta.`
      );
      audio.playBeep(220, 0.12, 'square');
      haptics.errorBuzz();
      return;
    }

    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore pointer capture error
    }

    // First valid stroke: advance the guided tutorial to step 2 (sectors /
    // finish line). It is NOT marked seen here — only a completed lap or an
    // explicit skip does that, so an erased first stroke brings help back.
    applyTutorialEvent('strokeStarted');
    segmentSnapshotsRef.current = [];

    setShowGuide(false);
    setDrawingError(null);
    setStrokeError(null);
    setIsDrawing(true);
    drawingSectorProgressRef.current = 0;
    setDrawingSectorProgress(0);
    drawingLapsCompletedRef.current = [...(activePlayer.lapPaths || [])];
    justSavedLapInMoveRef.current = false;

    const now = performance.now();
    const initSpeed = activeDrawingLapNumber > 1 ? 4.8 : 2.2;
    const firstPoint: Point = {
      x: currentStartAnchor.x,
      y: currentStartAnchor.y,
      t: now,
      speed: initSpeed
    };
    const startSeg = getTrackSurfaceInfo(firstPoint, track).segmentIdx;
    drawingSegmentIdxRef.current = startSeg;
    const initialList: Point[] = [firstPoint];
    if (distAnchor > 6) {
      const clampedInit = clampDrawnPointToTrackCorridor({ x, y }, track, startSeg);
      drawingSegmentIdxRef.current = clampedInit.segmentIdx;
      initialList.push({
        x: clampedInit.pt.x,
        y: clampedInit.pt.y,
        t: now + 8,
        speed: Math.max(2.4, initSpeed)
      });
    }

    drawnPointsRef.current = initialList;
    setDrawnPoints([...initialList]);
    setHasDrawnPoints(true);
    setActiveSpeed(initSpeed);
    setActiveMaxSafeSpeed(6.8);
    setActiveSafetyStatus('safe_corner');

    haptics.lightTap();
    audio.playBeep(523.25, 0.07, 'sine');
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!isDrawing || phase !== 'drawing' || !activePlayer) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;

    const rawPointer = getSvgPointFromEvent(e);
    const now = performance.now();
    const activePath = drawnPointsRef.current;
    if (activePath.length === 0) return;

    // Physically prevent drawing trajectories through outer or inner guardrails ("quitamiedos") across the infield
    const clampedCorridor = clampDrawnPointToTrackCorridor(
      rawPointer,
      track,
      drawingSegmentIdxRef.current
    );
    drawingSegmentIdxRef.current = clampedCorridor.segmentIdx;
    const { x, y } = clampedCorridor.pt;

    if (clampedCorridor.clampedAgainstBarrier && now - lastBarrierClampHapticRef.current > 180) {
      lastBarrierClampHapticRef.current = now;
      haptics.lightTap();
    }

    const lastPt = activePath[activePath.length - 1];
    const dist = Math.hypot(x - lastPt.x, y - lastPt.y);
    if (dist < 3.5) return;

    const dt = Math.max(4, now - lastPt.t);
    const rawSpeed = (dist / dt) * 15.5;

    const alpha = 0.28;
    const smoothedSpeed = lastPt.speed * (1 - alpha) + rawSpeed * alpha;
    const clampedSpeed = Math.max(1.2, Math.min(7.8, smoothedSpeed));

    const newPoint: Point = { x, y, t: now, speed: clampedSpeed };
    activePath.push(newPoint);
    setDrawnPoints([...activePath]);

    // Real-time corner vs straightaway evaluation
    const surface = getTrackSurfaceInfo(newPoint, track, drawingSegmentIdxRef.current);
    let pathCurv = 0;
    if (activePath.length >= 3) {
      const pPrev = activePath[Math.max(0, activePath.length - 3)];
      const pMid = activePath[activePath.length - 2];
      const a1 = Math.atan2(pMid.y - pPrev.y, pMid.x - pPrev.x);
      const a2 = Math.atan2(newPoint.y - pMid.y, newPoint.x - pMid.x);
      let diff = Math.abs(a2 - a1);
      if (diff > Math.PI) diff = Math.PI * 2 - diff;
      const span = Math.max(8, Math.hypot(newPoint.x - pPrev.x, newPoint.y - pPrev.y));
      pathCurv = diff / span;
    }

    const carGrip = carStats[activePlayer.carType]?.grip || 0.2;
    const maxSafe = getMaxSafeCornerSpeed(
      pathCurv,
      surface.trackCurvature,
      carGrip,
      surface.onAsphalt
    );
    const ratio = clampedSpeed / maxSafe;
    const isCornerSection = surface.trackCurvature > 0.0055 || pathCurv > 0.007;

    let liveStatus: SegmentSafetyInfo['status'] = 'safe_corner';
    if (ratio > 1.15) {
      liveStatus = 'danger_overspeed';
    } else if (ratio > 0.92 && isCornerSection) {
      liveStatus = 'warning_drift';
    } else if (!isCornerSection) {
      liveStatus = clampedSpeed >= 3.8 ? 'optimal_straight' : 'slow_straight';
    } else {
      liveStatus = 'safe_corner';
    }

    // Smooth F1 engine intake preview tone while drawing
    audio.updateDrawingEngine(clampedSpeed, liveStatus === 'danger_overspeed');

    setActiveMaxSafeSpeed(maxSafe);
    setActiveSafetyStatus(liveStatus);

    // Advance checkpoints synchronously via ref (zero stale closures!)
    let currentSector = drawingSectorProgressRef.current;
    while (currentSector < track.checkpoints.length) {
      const targetCp = track.checkpoints[currentSector];
      if (strokeSegmentCrossesGate(lastPt, newPoint, targetCp)) {
        currentSector++;
        drawingSectorProgressRef.current = currentSector;
        setDrawingSectorProgress(currentSector);
        segmentSnapshotsRef.current = [
          ...segmentSnapshotsRef.current.filter((snap) => snap.sector < currentSector),
          { sector: currentSector, length: activePath.length }
        ];
        haptics.sectorPass();
      } else {
        break;
      }
    }

    setActiveSpeed(clampedSpeed);

    // CONTINUOUS MULTI-LAP FINISH LINE CROSSING:
    // If all sectors are cleared and finger crosses the start/finish line forward, save THIS lap immediately!
    if (
      currentSector >= track.checkpoints.length &&
      activePath.length >= 12 &&
      checkSegmentCrossing(lastPt, newPoint, track.startLine)
    ) {
      const gridAngle = track.startGrid[0].angle;
      // Sentido del cruce con la MISMA regla que aplica validateStroke al
      // soltar (finishCrossingAccepted): ventana de aproximación o, si el
      // vaivén junto a la meta la contamina, el segmento físico del cruce
      // apuntando en el sentido de carrera. Así el guardado en vivo y la
      // validación al soltar nunca discrepan sobre el mismo cruce.
      const drawVec = finishSmoothingVector(activePath, activePath.length - 1, gridAngle);

      if (finishCrossingAccepted(activePath, activePath.length - 1, gridAngle)) {
        const finalSmoothLap = buildFinalizedLapPath(activePath, drawVec);

        if (redrawLapTarget !== null) {
          // Replacing one specific lap cleanly
          useGameStore.getState().replaceLapPath(activePlayer.id, redrawLapTarget, finalSmoothLap);
          setInspectLapIndex(redrawLapTarget);
          setRedrawLapTarget(null);
          activePointerIdRef.current = null;
          setIsDrawing(false);
          audio.stopDrawingEngine();
          audio.playBeep(587.33, 0.08, 'sine');
          audio.playBeep(880.0, 0.16, 'sine');
          haptics.finishLap();
          drawnPointsRef.current = [];
          setDrawnPoints([]);
          setHasDrawnPoints(false);
          setActiveSpeed(null);
          setActiveMaxSafeSpeed(null);
          drawingSectorProgressRef.current = 0;
          setDrawingSectorProgress(0);
          setLapSavedNotice(`✅ Vuelta ${redrawLapTarget + 1} actualizada`);
          return;
        }

        // Save completed lap to store & synchronous ref
        drawingLapsCompletedRef.current = [...drawingLapsCompletedRef.current, finalSmoothLap];
        justSavedLapInMoveRef.current = true;
        onPathDrawn(activePlayer.id, finalSmoothLap);
        const completedCount = drawingLapsCompletedRef.current.length;

        audio.playBeep(587.33 + completedCount * 45, 0.09, 'sine');
        haptics.finishLap();

        if (completedCount >= totalLaps) {
          // ALL LAPS COMPLETED! Stop drawing cleanly & show Ready-to-Race panel
          audio.playBeep(880.0, 0.18, 'sine');
          audio.stopDrawingEngine();
          activePointerIdRef.current = null;
          setIsDrawing(false);
          drawnPointsRef.current = [];
          setDrawnPoints([]);
          setHasDrawnPoints(false);
          setActiveSpeed(null);
          setActiveMaxSafeSpeed(null);
          drawingSectorProgressRef.current = 0;
          setDrawingSectorProgress(0);
          setInspectLapIndex(0);
          setLapSavedNotice(
            totalLaps > 1
              ? `🏁 ¡${totalLaps} vueltas guardadas! Cada vuelta tiene su propia trazada`
              : '🏁 ¡Trazada guardada! Listo para correr'
          );
          return;
        }

        // MORE LAPS REMAINING: Keep dragging seamlessly into Lap N+1 without lifting finger!
        drawingSectorProgressRef.current = 0;
        setDrawingSectorProgress(0);
        const nextLapStartPt: Point = {
          x: newPoint.x,
          y: newPoint.y,
          t: now,
          speed: Math.max(3.8, clampedSpeed)
        };
        drawnPointsRef.current = [nextLapStartPt];
        setDrawnPoints([nextLapStartPt]);
        setLapSavedNotice(
          `✅ Vuelta ${completedCount} guardada · ¡Sigue dibujando V${completedCount + 1}/${totalLaps}!`
        );
      }
    }
  };

  const handlePointerUp = (e?: React.PointerEvent<SVGSVGElement>) => {
    if (e && activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
      return;
    }
    activePointerIdRef.current = null;
    audio.stopDrawingEngine();
    // Governor safe moment (Fase 6): the stroke just ended — apply any
    // pending DPR/post target now, never mid-stroke.
    applyPendingQualityRef.current();
    if (!isDrawing) return;
    setIsDrawing(false);

    const activePath = [...drawnPointsRef.current];
    const justCompletedLap = justSavedLapInMoveRef.current;
    justSavedLapInMoveRef.current = false;

    // If the user crossed the finish line to save Lap K and then lifted their finger right after,
    // cleanly pause before Lap K+1 with ZERO error!
    if (justCompletedLap && activePath.length < 22 && drawingSectorProgressRef.current === 0) {
      drawnPointsRef.current = [];
      setDrawnPoints([]);
      setHasDrawnPoints(false);
      setActiveSpeed(null);
      setActiveMaxSafeSpeed(null);
      drawingSectorProgressRef.current = 0;
      setDrawingSectorProgress(0);
      return;
    }

    // DIBUJO INDULGENTE (Fase 3): la validación al soltar ya no borra el
    // trazo. validateStroke (lógica pura, con las indulgencias históricas:
    // autocompletado a ≤65 de meta) solo clasifica el resultado; si hay
    // fallo, el trazo SE CONSERVA en pantalla, el error queda marcado de
    // forma específica (puerta/meta en rojo + aviso persistente) y el
    // jugador puede seguir desde el final, deshacer el último tramo o
    // borrarlo con el botón Borrar. No cuenta como vuelta válida.
    const validation = validateStroke(activePath, track);

    if (validation.kind !== 'valid') {
      const message = strokeFailureMessage(validation.kind, {
        lapNumber: activeDrawingLapNumber,
        checkpointsCrossed: validation.checkpointsCrossed,
        requiredCheckpoints: track.checkpoints.length
      });
      setDrawingError(message);
      setStrokeError({
        kind: validation.kind,
        nextCheckpointIndex:
          validation.kind === 'missing_checkpoints' ? validation.nextCheckpointIndex : null,
        message
      });
      if (validation.kind !== 'too_short') {
        audio.playBeep(180, 0.2, 'triangle');
        haptics.errorBuzz();
      }
      // El progreso de sectores refleja lo realmente cruzado en orden; los
      // puntos y las fotos por checkpoint quedan intactos para poder
      // continuar el trazo o deshacer el último tramo.
      drawingSectorProgressRef.current = validation.checkpointsCrossed;
      setDrawingSectorProgress(validation.checkpointsCrossed);
      setActiveSpeed(null);
      setActiveMaxSafeSpeed(null);
      return;
    }

    const finishCrossIdx = validation.finishCrossIdx;
    const effectivePath = validation.points;
    // Dirección de suavizado final = la evidencia que aceptó el cruce
    // (ventana de aproximación, o el segmento físico si el vaivén junto a
    // la meta contaminó la ventana): nunca el último micro-segmento suelto
    // ni una ventana que apunte hacia atrás.
    const drawVec = finishSmoothingVector(
      effectivePath,
      finishCrossIdx,
      track.startGrid[0].angle
    );

    const finalSmoothPath = buildFinalizedLapPath(
      effectivePath.slice(0, finishCrossIdx + 1),
      drawVec
    );

    audio.playBeep(587.33, 0.09, 'sine');
    audio.playBeep(880.0, 0.18, 'sine');
    haptics.finishLap();

    if (redrawLapTarget !== null) {
      useGameStore.getState().replaceLapPath(activePlayer.id, redrawLapTarget, finalSmoothPath);
      setInspectLapIndex(redrawLapTarget);
      setLapSavedNotice(`✅ Vuelta ${redrawLapTarget + 1} actualizada`);
      setRedrawLapTarget(null);
    } else {
      const nextCount = (activePlayer.lapPaths?.length || 0) + 1;
      onPathDrawn(activePlayer.id, finalSmoothPath);
      if (nextCount < totalLaps) {
        setLapSavedNotice(
          `✅ Vuelta ${nextCount} guardada · Toca la meta para dibujar V${nextCount + 1}/${totalLaps}`
        );
      } else {
        setInspectLapIndex(0);
        setLapSavedNotice(
          totalLaps > 1
            ? `🏁 ¡${totalLaps} vueltas guardadas! Listo para correr`
            : '🏁 ¡Trazada guardada! Listo para correr'
        );
      }
    }

    drawnPointsRef.current = [];
    setDrawnPoints([]);
    setHasDrawnPoints(false);
    setActiveSpeed(null);
    setActiveMaxSafeSpeed(null);
    drawingSectorProgressRef.current = 0;
    setDrawingSectorProgress(0);
    setDrawingError(null);
    setStrokeError(null);
  };

  const handleClear = () => {
    // Borrado explícito de la vuelta: es la ÚNICA vía que borra todo el trazo.
    activePointerIdRef.current = null;
    drawnPointsRef.current = [];
    setDrawnPoints([]);
    setHasDrawnPoints(false);
    setActiveSpeed(null);
    setActiveMaxSafeSpeed(null);
    segmentSnapshotsRef.current = [];
    setStrokeError(null);
    drawingSectorProgressRef.current = 0;
    setDrawingSectorProgress(0);
    setDrawingError(null);
    audio.playBeep(330, 0.12, 'sawtooth');
  };

  const handleUndoLastLap = () => {
    if (!activePlayer) return;
    handleClear();
    setRedrawLapTarget(null);
    useGameStore.getState().removeLastLapPath(activePlayer.id);
    setLapSavedNotice(null);
  };

  const handleRedrawCompleted = () => {
    activePointerIdRef.current = null;
    drawnPointsRef.current = [];
    setDrawnPoints([]);
    setHasDrawnPoints(false);
    setActiveSpeed(null);
    setActiveMaxSafeSpeed(null);
    drawingSectorProgressRef.current = 0;
    setDrawingSectorProgress(0);
    setDrawingError(null);
    setStrokeError(null);
    segmentSnapshotsRef.current = [];
    setRedrawLapTarget(null);
    setInspectLapIndex(0);
    setLapSavedNotice(null);
    audio.playBeep(330, 0.1, 'sine');
    useGameStore.getState().clearDrawnPaths();
  };

  const handleExitToMenu = () => {
    raceSessionIdRef.current++;
    isRacingRef.current = false;
    activePointerIdRef.current = null;
    if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current);
    if (finishCountdownTimerRef.current) clearTimeout(finishCountdownTimerRef.current);
    if (lapBannerTimerRef.current) clearTimeout(lapBannerTimerRef.current);
    audio.stopAll();
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    useGameStore.getState().goToMenu();
  };

  const cycleCameraMode = () => {
    setCameraMode((prev) =>
      prev === 'helicopter'
        ? 'onboard'
        : prev === 'onboard'
          ? 'chase'
          : prev === 'chase'
            ? 'circuit'
            : 'helicopter'
    );
  };

  const targetCarId = focusedPlayerId || players[activePlayerIndex]?.id || players[0]?.id;
  const activeCarObj =
    activeCars.find((c) => c.playerId === targetCarId) ||
    activeCars.find((c) => !c.finished && !c.disqualified) ||
    activeCars[0];
  const activeDrawnTipObj = drawnPoints.length > 0 ? drawnPoints[drawnPoints.length - 1] : null;

  const focusedSpeedKmh = activeCarObj ? Math.round(Math.hypot(activeCarObj.vx, activeCarObj.vy) * F1_KMH_FACTOR) : 0;
  const focusedGear = Math.min(8, Math.max(1, Math.ceil(focusedSpeedKmh / 43)));

  // Analyze active drawing or completed human player path for tactical corner speed feedback
  const activeDrawingSafety = React.useMemo(() => {
    if (drawnPoints.length < 2 || !activePlayer) return null;
    const grip = carStats[activePlayer.carType]?.grip || 0.2;
    return analyzeDrawnPathSafety(drawnPoints, track, grip);
  }, [drawnPoints, activePlayer, carStats, track]);

  const completedHumanPlayer = players.find(
    (p) => !p.isAI && ((p.lapPaths?.length || 0) > 0 || p.drawnPath.length > 1)
  );
  const completedHumanLaps =
    completedHumanPlayer?.lapPaths && completedHumanPlayer.lapPaths.length > 0
      ? completedHumanPlayer.lapPaths
      : completedHumanPlayer?.drawnPath?.length
        ? [completedHumanPlayer.drawnPath]
        : [];
  const safeInspectLapIndex = Math.min(
    Math.max(0, inspectLapIndex),
    Math.max(0, completedHumanLaps.length - 1)
  );
  const inspectedLapPath = completedHumanLaps[safeInspectLapIndex] || [];
  const completedSafetyReport = React.useMemo(() => {
    if (!completedHumanPlayer || inspectedLapPath.length < 2) return null;
    const grip = carStats[completedHumanPlayer.carType]?.grip || 0.2;
    return analyzeDrawnPathSafety(inspectedLapPath, track, grip);
  }, [completedHumanPlayer, inspectedLapPath, carStats, track]);

  // Precompute the Perfect Lap Guide & Speed Callouts for the active player's car grip
  const activeCarGrip = activePlayer ? carStats[activePlayer.carType]?.grip || 0.2 : 0.2;
  const perfectLapGuide = React.useMemo(() => {
    return getPerfectLapGuide(track, activeCarGrip, activePlayerIndex);
  }, [track, activeCarGrip, activePlayerIndex]);

  // Animate the Ghost Car along the Perfect Lap path at the exact ideal speed when enabled
  useEffect(() => {
    if (phase !== 'drawing' || !showPerfectLap || perfectLapGuide.perfectPath.length < 2) {
      return;
    }
    let rafId: number;
    let lastTime = performance.now();
    const animateGhost = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      setGhostFloatIdx((prev) => {
        const len = perfectLapGuide.perfectPath.length;
        const currIdx = Math.min(len - 1, Math.floor(prev));
        const ptSpeed = perfectLapGuide.perfectPath[currIdx]?.speed || 6.5;
        // Fast F1 qualifying pace along the Perfect Lap line
        const next = prev + ptSpeed * dt * 5.2;
        return next >= len - 1 ? 0 : next;
      });
      rafId = requestAnimationFrame(animateGhost);
    };
    rafId = requestAnimationFrame(animateGhost);
    return () => cancelAnimationFrame(rafId);
  }, [phase, showPerfectLap, perfectLapGuide]);

  const ghostCursorData = React.useMemo(() => {
    if (!showPerfectLap || perfectLapGuide.perfectPath.length < 2) return null;
    const path = perfectLapGuide.perfectPath;
    const idx = Math.min(path.length - 2, Math.max(0, Math.floor(ghostFloatIdx)));
    const frac = ghostFloatIdx - idx;
    const p1 = path[idx];
    const p2 = path[idx + 1] || p1;
    const x = p1.x + (p2.x - p1.x) * frac;
    const y = p1.y + (p2.y - p1.y) * frac;
    const speed = p1.speed + (p2.speed - p1.speed) * frac;
    const kmh = Math.round(speed * F1_KMH_FACTOR);
    const angleDeg = (Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180) / Math.PI;
    const isCornerSlow = speed < 5.6;
    return { x, y, kmh, angleDeg, isCornerSlow };
  }, [showPerfectLap, perfectLapGuide, ghostFloatIdx]);

  return (
    <div
      className={`${
        isVirtualFullscreen
          ? 'fixed inset-0 z-50 bg-slate-950 safe-fullscreen-pad sm:p-3 flex flex-col items-center justify-between w-screen h-dvh overflow-hidden'
          : 'flex flex-col items-center w-full bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-2xl p-2 sm:p-4'
      } transition-all duration-300`}
      id="game-canvas-container"
    >
      {/* 3D R3F Viewport Wrapper — automatically adapts to 5:8 vertical on portrait phones or 8:5 horizontal on landscape! */}
      <div
        className={`relative border border-slate-800 rounded-xl shadow-inner overflow-hidden bg-slate-950 ${
          isVirtualFullscreen ? 'flex-1 w-full flex items-center justify-center min-h-0' : 'w-full'
        }`}
        style={
          isVirtualFullscreen
            ? {
                aspectRatio: usePortraitLayout ? '5 / 8' : '8 / 5',
                maxHeight: '100%',
                maxWidth: '100%'
              }
            : {
                aspectRatio: '8 / 5'
              }
        }
      >
        {/* Unified Non-Overlapping Top HUD Overlay (Clean on 360px iPhone SE, Android & Desktop!) */}
        <div className="absolute top-0 inset-x-0 flex items-start justify-between gap-1.5 p-2 sm:p-2.5 z-30 pointer-events-none">
          {/* Top-left Quick Controls */}
          <div className="flex flex-wrap items-center gap-1 sm:gap-1.5 pointer-events-auto max-w-[56%] sm:max-w-[68%]">
            {isVirtualFullscreen && (
              <button
                onClick={handleExitToMenu}
                className="bg-slate-950/90 hover:bg-rose-950/90 active:scale-95 border border-slate-800 hover:border-rose-500/60 text-slate-200 hover:text-white px-2 py-1.5 sm:px-2.5 min-h-[34px] rounded-lg shadow-lg flex items-center gap-1 sm:gap-1.5 transition-all cursor-pointer text-[10px] sm:text-xs font-mono font-bold"
                title="Volver al menú principal"
              >
                <Home className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                <span className="hidden xs:inline sm:inline">MENÚ</span>
              </button>
            )}

            {/* Desktop window toggle (hidden on mobile phones where fullscreen is always optimal) */}
            {!isMobileDevice && (
              <button
                onClick={() => {
                  audio.playBeep(600, 0.07, 'sine');
                  const container = document.getElementById('game-canvas-container');
                  if (!isVirtualFullscreen) {
                    container?.requestFullscreen?.().catch(() => {});
                    setIsVirtualFullscreen(true);
                  } else {
                    if (document.fullscreenElement) {
                      document.exitFullscreen?.().catch(() => {});
                    }
                    setIsVirtualFullscreen(false);
                  }
                }}
                className="bg-slate-950/90 hover:bg-slate-900 border border-slate-800 hover:border-slate-700 text-white px-2.5 py-1.5 min-h-[34px] rounded-lg shadow-lg flex items-center gap-1.5 transition-colors cursor-pointer text-[10px] sm:text-xs font-mono font-bold"
                title={isVirtualFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
              >
                {isVirtualFullscreen ? (
                  <>
                    <Minimize2 className="w-3.5 h-3.5 text-amber-400" />
                    <span className="text-amber-400">VENTANA</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-emerald-400">PANTALLA COMPLETA</span>
                  </>
                )}
              </button>
            )}

            {isVirtualFullscreen && (
              <button
                onClick={() => {
                  audio.playBeep(520, 0.06, 'sine');
                  haptics.lightTap();
                  setManualOrientationOverride(!usePortraitLayout);
                }}
                className="bg-slate-950/90 hover:bg-slate-900 active:scale-95 border border-slate-800 hover:border-slate-700 text-slate-200 px-2 py-1.5 sm:px-2.5 min-h-[34px] rounded-lg shadow-lg flex items-center gap-1 sm:gap-1.5 transition-all cursor-pointer text-[10px] sm:text-xs font-mono font-bold"
                title="Girar orientación del circuito 90°"
              >
                <Smartphone
                  className={`w-3.5 h-3.5 text-cyan-400 transition-transform shrink-0 ${
                    usePortraitLayout ? 'rotate-0' : 'rotate-90'
                  }`}
                />
                <span className="hidden sm:inline">
                  {usePortraitLayout ? 'VISTA VERTICAL' : 'VISTA HORIZONTAL'}
                </span>
                <span className="sm:hidden">{usePortraitLayout ? '90°' : '90°'}</span>
              </button>
            )}

            {/* Botón de Vuelta Perfecta interactiva en fase de trazado */}
            {phase === 'drawing' && (
              <>
                <button
                  onClick={() => {
                    haptics.lightTap();
                    setShowPerfectLap((prev) => !prev);
                    setGhostFloatIdx(0);
                  }}
                  className={`px-2 py-1.5 sm:px-2.5 min-h-[34px] rounded-lg shadow-lg flex items-center gap-1 sm:gap-1.5 transition-all active:scale-95 cursor-pointer text-[10px] sm:text-xs font-mono font-bold border ${
                    showPerfectLap
                      ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300 shadow-emerald-500/20'
                      : 'bg-slate-950/90 hover:bg-slate-900 border-slate-800 hover:border-emerald-500/50 text-slate-200'
                  }`}
                  title="Ver demostración de la Vuelta Perfecta con velocidades ideales"
                >
                  <Sparkles className={`w-3.5 h-3.5 shrink-0 ${showPerfectLap ? 'text-emerald-300' : 'text-amber-400'}`} />
                  <span className="hidden sm:inline">
                    {showPerfectLap ? 'OCULTAR VUELTA PERFECTA' : 'VER VUELTA PERFECTA'}
                  </span>
                  <span className="sm:hidden">{showPerfectLap ? 'OCULTAR' : 'GUÍA PRO'}</span>
                </button>

                {showPerfectLap && activePlayer && !isDrawingBlockedByReady && (
                  <button
                    onClick={() => {
                      haptics.finishLap();
                      const proLapPath = perfectLapGuide.perfectPath;
                      if (redrawLapTarget !== null) {
                        useGameStore
                          .getState()
                          .replaceLapPath(activePlayer.id, redrawLapTarget, proLapPath);
                        setInspectLapIndex(redrawLapTarget);
                        setLapSavedNotice(`✅ Vuelta ${redrawLapTarget + 1} cargada (Pro)`);
                        setRedrawLapTarget(null);
                      } else {
                        const nextLapNum = (activePlayer.lapPaths?.length || 0) + 1;
                        onPathDrawn(activePlayer.id, proLapPath);
                        if (nextLapNum < totalLaps) {
                          setLapSavedNotice(
                            `✅ V${nextLapNum} Pro guardada · Dibuja V${nextLapNum + 1}/${totalLaps}`
                          );
                        } else {
                          setInspectLapIndex(0);
                          setLapSavedNotice(`🏁 ¡${totalLaps} vueltas listas!`);
                        }
                      }
                      drawnPointsRef.current = [];
                      setDrawnPoints([]);
                      setHasDrawnPoints(false);
                      setActiveSpeed(null);
                      setActiveMaxSafeSpeed(null);
                      setDrawingError(null);
                      setStrokeError(null);
                      segmentSnapshotsRef.current = [];
                      drawingSectorProgressRef.current = 0;
                      setDrawingSectorProgress(0);
                    }}
                    className="bg-amber-400 hover:bg-amber-300 active:scale-95 text-slate-950 px-2.5 py-1.5 min-h-[34px] rounded-lg shadow-lg flex items-center gap-1 transition-all cursor-pointer text-[10px] sm:text-xs font-mono font-extrabold"
                    title={`Cargar Vuelta Perfecta para la Vuelta ${activeDrawingLapNumber}`}
                  >
                    <span className="hidden sm:inline-flex items-center gap-1">
                      <Zap className="w-3.5 h-3.5" /> USAR PRO (V{activeDrawingLapNumber}/{totalLaps})
                    </span>
                    <span className="sm:hidden inline-flex items-center gap-1"><Zap className="w-3.5 h-3.5" /> PRO V{activeDrawingLapNumber}</span>
                  </button>
                )}
              </>
            )}

            {phase === 'racing' && (
              <button
                onClick={() => {
                  haptics.lightTap();
                  cycleCameraMode();
                }}
                className="bg-slate-950/90 hover:bg-slate-900 active:scale-95 border border-slate-800 hover:border-cyan-500/50 text-white px-2 py-1.5 sm:px-2.5 min-h-[34px] rounded-lg shadow-lg flex items-center gap-1 sm:gap-1.5 transition-all cursor-pointer text-[10px] sm:text-xs font-mono font-bold"
                title="Alternar cámara de carrera (TV, Onboard F1, Persecución, Circuito)"
              >
                {cameraMode === 'helicopter' ? (
                  <>
                    <Camera className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span className="text-amber-400">
                      <span className="hidden sm:inline">TV DINÁMICA</span>
                      <span className="sm:hidden">TV</span>
                    </span>
                  </>
                ) : cameraMode === 'onboard' ? (
                  <>
                    <Video className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    <span className="text-rose-400">
                      <span className="hidden sm:inline">ONBOARD T-CAM F1</span>
                      <span className="sm:hidden">T-CAM</span>
                    </span>
                  </>
                ) : cameraMode === 'chase' ? (
                  <>
                    <Video className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    <span className="text-cyan-400">
                      <span className="hidden sm:inline">PERSECUCIÓN 3D</span>
                      <span className="sm:hidden">CHASE</span>
                    </span>
                  </>
                ) : (
                  <>
                    <Eye className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="text-emerald-400">
                      <span className="hidden sm:inline">CIRCUITO COMPLETO</span>
                      <span className="sm:hidden">MAPA</span>
                    </span>
                  </>
                )}
              </button>
            )}

            {/* Time-of-Day Graphics Switcher */}
            <button
              onClick={() => {
                haptics.lightTap();
                setLightingPreset(
                  lightingPreset === 'day'
                    ? 'sunset'
                    : lightingPreset === 'sunset'
                      ? 'night'
                      : 'day'
                );
              }}
              className="bg-slate-950/90 hover:bg-slate-900 active:scale-95 border border-slate-800 hover:border-amber-500/50 text-white px-2 py-1.5 sm:px-2.5 min-h-[34px] rounded-lg shadow-lg flex items-center gap-1 transition-all cursor-pointer text-[10px] sm:text-xs font-mono font-bold"
              title="Cambiar hora del día (Día Real GP / Tarde Dorada / Noche Focos GP)"
            >
              {lightingPreset === 'day' ? (
                <span className="text-emerald-300 flex items-center gap-1">
                  <Sun className="w-3.5 h-3.5" /> <span className="hidden sm:inline">DÍA GP</span>
                </span>
              ) : lightingPreset === 'sunset' ? (
                <span className="text-amber-300 flex items-center gap-1">
                  <Sunset className="w-3.5 h-3.5" /> <span className="hidden sm:inline">OCASO</span>
                </span>
              ) : (
                <span className="text-cyan-300 flex items-center gap-1">
                  <Moon className="w-3.5 h-3.5" /> <span className="hidden sm:inline">NOCHE</span>
                </span>
              )}
            </button>

            {/* Dynamic Wet / Dry Weather Graphics Switcher */}
            <button
              onClick={() => {
                haptics.lightTap();
                setWeather(weather === 'dry' ? 'rain' : 'dry');
                audio.playBeep(weather === 'dry' ? 320 : 480, 0.06, 'sine');
              }}
              className={`bg-slate-950/90 hover:bg-slate-900 active:scale-95 border px-2 py-1.5 sm:px-2.5 min-h-[34px] rounded-lg shadow-lg flex items-center gap-1 transition-all cursor-pointer text-[10px] sm:text-xs font-mono font-bold ${
                weather === 'rain'
                  ? 'border-cyan-400/70 text-cyan-300'
                  : 'border-slate-800 hover:border-emerald-500/50 text-slate-200'
              }`}
              title="Alternar meteorología 3D en tiempo real (Asfalto Seco PBR / Lluvia GP con charcos y spray)"
            >
              {weather === 'rain' ? (
                <span className="flex items-center gap-1">
                  <CloudRain className="w-3.5 h-3.5" /> <span className="hidden sm:inline">LLUVIA GP</span>
                </span>
              ) : (
                <span className="flex items-center gap-1">
                  <CloudOff className="w-3.5 h-3.5" /> <span className="hidden sm:inline">SECO</span>
                </span>
              )}
            </button>

            {/* Interactive Lap Count Selector Pill during Drawing */}
            {phase === 'drawing' && (
              <button
                type="button"
                onClick={() => {
                  const cycle = [1, 2, 3, 5];
                  const nextLaps = cycle[(cycle.indexOf(totalLaps) + 1) % cycle.length];
                  setRedrawLapTarget(null);
                  setInspectLapIndex(0);
                  setTotalLaps(nextLaps);
                  haptics.lightTap();
                  audio.playBeep(420 + nextLaps * 35, 0.06, 'sine');
                }}
                className="bg-slate-950/90 hover:bg-slate-900 active:scale-95 border border-amber-500/40 hover:border-amber-400 text-amber-300 text-[10px] sm:text-xs font-mono font-extrabold px-2 py-1.5 sm:px-2.5 min-h-[34px] rounded-lg flex items-center gap-1 cursor-pointer shadow-lg transition-all"
                title="Toca para cambiar el número de vueltas del Gran Premio (1, 2, 3 o 5 vueltas)"
              >
                <Flag className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>{totalLaps}V</span>
              </button>
            )}

            {/* User pause during Racing */}
            {phase === 'racing' && !countdownValue && (
              <button
                type="button"
                onClick={toggleRacePause}
                className="bg-slate-950/90 hover:bg-slate-900 active:scale-95 border border-rose-500/50 hover:border-rose-400 text-rose-300 text-[10px] sm:text-xs font-mono font-extrabold px-2 py-1.5 sm:px-2.5 min-h-[34px] rounded-lg flex items-center gap-1 cursor-pointer shadow-lg transition-all"
                title="Pausar la carrera"
              >
                {isRacePaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                <span>{isRacePaused ? 'SEGUIR' : 'PAUSA'}</span>
              </button>
            )}

            {/* Desktop Live Lap Counter Pill during Racing (compact mobile shows it cleanly in the right leaderboard + bottom dock) */}
            {phase === 'racing' && (
              <div className="hidden sm:flex bg-slate-950/95 border border-amber-500/50 text-white text-xs font-mono px-2.5 py-1.5 min-h-[34px] rounded-lg items-center gap-1.5 shadow-lg">
                <Flag className="w-3.5 h-3.5 text-amber-400" />
                <span className="font-extrabold text-amber-300">
                  VUELTA {Math.min(totalLaps, activeCarObj?.lap || 1)} / {totalLaps}
                </span>
              </div>
            )}

            {/* La píldora V/S de dibujo ya NO vive en este overlay: flotaba
                sobre el SVG y tapaba etiquetas del trazado (p. ej. «RECTA
                359») y parte del circuito. El progreso de sectores se ve
                ahora en el dock inferior, en flujo, junto al estado del
                piloto (que ya muestra la vuelta en curso). */}

            {/* Undo last drawn segment (fixed at each checkpoint; before the
                first checkpoint it trims only the last stretch by distance) */}
            {phase === 'drawing' &&
              !isDrawingBlockedByReady &&
              (drawingSectorProgress > 0 || drawnPoints.length > 1) && (
              <button
                type="button"
                onClick={handleUndoSegment}
                className="bg-slate-950/90 hover:bg-slate-900 active:scale-95 border border-cyan-500/50 hover:border-cyan-400 text-cyan-300 text-[10px] sm:text-xs font-mono font-extrabold px-2 py-1.5 sm:px-2.5 min-h-[34px] rounded-lg flex items-center gap-1 cursor-pointer shadow-lg transition-all"
                title="Borrar el último tramo dibujado (desde el último checkpoint)"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>DESHACER TRAMO</span>
              </button>
            )}
          </div>

          {/* Top-right Interactive Live Racing Leaderboard HUD — NEVER overlaps left buttons! */}
          {phase === 'racing' && !countdownValue && (
            <div className="pointer-events-auto bg-slate-950/90 border border-slate-800 rounded-xl p-2 shadow-xl w-[54vw] max-w-[208px] sm:w-auto sm:min-w-[195px] sm:max-w-[245px] shrink-0">
              <div className="flex items-center justify-between gap-1 pb-1 mb-1 border-b border-slate-800 text-[11px] sm:text-xs font-mono text-slate-300 uppercase tracking-wider">
                <span className="flex items-center gap-1 font-bold text-amber-300">
                  <Trophy className="w-3 h-3 text-amber-400 shrink-0" />
                  V{Math.min(totalLaps, activeCarObj?.lap || 1)}/{totalLaps}
                </span>
                <span className="text-[10px] sm:text-[11px] text-slate-400 normal-case tracking-normal">Toca para seguir</span>
              </div>
              <div className="space-y-0.5 sm:space-y-1">
                {[...activeCars]
                  .sort((a, b) => {
                    if (a.finished && !b.finished) return -1;
                    if (!a.finished && b.finished) return 1;
                    if (a.finished && b.finished) return (a.timeFinished || 0) - (b.timeFinished || 0);
                    const pathA = racePathsRef.current[a.playerId]?.length || 1;
                    const pathB = racePathsRef.current[b.playerId]?.length || 1;
                    const progA = a.lap - 1 + a.targetIndex / pathA;
                    const progB = b.lap - 1 + b.targetIndex / pathB;
                    return progB - progA;
                  })
                  .map((car, rank) => {
                    const p = players.find((player) => player.id === car.playerId);
                    const pColor = p ? p.color || carStats[p.carType]?.color || '#3b82f6' : '#3b82f6';
                    const speed = Math.round(Math.hypot(car.vx, car.vy) * F1_KMH_FACTOR);
                    const isFocused = activeCarObj?.playerId === car.playerId;

                    return (
                      <button
                        key={car.playerId}
                        type="button"
                        onClick={() => {
                          haptics.lightTap();
                          setFocusedPlayerId(car.playerId);
                        }}
                        className={`w-full flex items-center justify-between gap-1 sm:gap-2 px-1 sm:px-1.5 py-1 rounded-md text-[11px] sm:text-xs font-mono transition-colors cursor-pointer ${
                          isFocused
                            ? 'bg-slate-800/90 ring-1 ring-cyan-500/50'
                            : 'hover:bg-slate-900/80'
                        }`}
                      >
                        <div className="flex items-center gap-1 min-w-0">
                          <span
                            className={`w-4 h-4 sm:w-4 sm:h-4 rounded text-[10px] sm:text-[11px] font-bold flex items-center justify-center shrink-0 ${
                              rank === 0
                                ? 'bg-amber-400 text-slate-950'
                                : rank === 1
                                  ? 'bg-slate-300 text-slate-950'
                                  : 'bg-slate-800 text-slate-300'
                            }`}
                          >
                            {rank + 1}
                          </span>
                          <span
                            className="w-2 h-2 sm:w-2.5 sm:h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: pColor }}
                          />
                          <span className="text-white font-medium truncate text-[11px] sm:text-xs">
                            {p?.name || 'Piloto'}
                          </span>
                        </div>
                        <span className="text-[11px] sm:text-xs font-bold shrink-0 tabular-nums">
                          {car.finished ? (
                            <span className="text-emerald-400 flex items-center gap-0.5">
                              <CheckCircle2 className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                              {((car.timeFinished || 0) / 1000).toFixed(1)}s
                            </span>
                          ) : car.disqualified ? (
                            <span className="text-rose-400">Desc.</span>
                          ) : car.offTrack ? (
                            <span className="text-amber-400 font-extrabold">GRV {speed}</span>
                          ) : (car.overspeedTimer || 0) > 0 ? (
                            <span className="text-rose-400 font-extrabold">SUB {speed}</span>
                          ) : (
                            <span className="text-cyan-400">{speed}</span>
                          )}
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>
          )}
        </div>

        <CanvasErrorBoundary onReset={() => setCanvasResetKey((k) => k + 1)}>
        <Canvas
          key={canvasResetKey}
          shadows
          dpr={canvasDpr}
          gl={{ antialias: true, powerPreference: 'high-performance' }}
          onCreated={({ gl }) => {
            setSceneBuilt(true);
            gl.domElement.addEventListener(
              'webglcontextlost',
              (e) => {
                e.preventDefault();
                setCanvasResetKey((k) => k + 1);
              },
              false
            );
          }}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
        >
          <PerspectiveCamera
            makeDefault
            position={[400, 250, 536.7]}
            fov={50}
            near={0.6}
            far={2800}
          />

          <SceneAtmosphere
            preset={lightingPreset}
            weather={weather}
            shadowFocus={
              activeCarObj ? [activeCarObj.x, 500 - activeCarObj.y] : [400, 250]
            }
            carsStateRef={carsStateRef}
            focusedPlayerId={focusedPlayerId}
            tightShadows={phase === 'racing' && cameraMode !== 'circuit'}
            shadowMapSize={isMobileDevice ? 1024 : adaptiveShadowSize}
          />

          <TrackMesh
            track={track}
            countdownValue={countdownValue}
            lightingPreset={lightingPreset}
            weather={weather}
          />
          <Environment3D
            track={track}
            lightingPreset={lightingPreset}
            weather={weather}
            carsStateRef={carsStateRef}
            players={players}
          />
          <Skidmarks3D skidmarksRef={skidmarksRef} />

          {players.map((p, idx) => {
            const grid = track.startGrid[idx] || track.startGrid[0];
            const stats = carStats[p.carType];
            const gridSurf = getTrackSurfaceInfo({ x: grid.x, y: grid.y }, track);
            const isActiveCar =
              phase === 'racing'
                ? p.id === (targetCarId || players[0]?.id)
                : p.id === activePlayer?.id;

            return (
              <Car3D
                key={p.id}
                playerId={p.id}
                carsStateRef={carsStateRef}
                track={track}
                isRacing={phase === 'racing'}
                weather={weather}
                color={p.color || stats.color}
                position={[grid.x, 500 - grid.y, gridSurf.elevationZ + 0.15]}
                angle={grid.angle}
                bankAngle={gridSurf.bankAngleRad}
                isDrifting={false}
                isBraking={false}
                lodQualityCap={lodCapForQuality(appliedQuality)}
                name={p.name}
                active={isActiveCar}
                speed={0}
                showLabel={false}
              />
            );
          })}

          {phase === 'racing' &&
            cameraMode !== 'onboard' &&
            players.map((p) => {
              const carObj = activeCars.find((c) => c.playerId === p.id);
              const carLap = carObj?.lap || 1;
              const lapList = raceLapPathsRef.current[p.id];
              const rPath =
                (lapList && lapList[carLap - 1]) || racePathsRef.current[p.id] || p.drawnPath;
              if (rPath.length > 0) {
                return (
                  <GlowingSpline
                    key={`static-path-${p.id}-lap-${carLap}`}
                    path={rPath}
                    track={track}
                    colorOverride={p.color}
                    isCompleted={true}
                  />
                );
              }
              return null;
            })}

          <SmokeParticles
            particlesRef={particlesRef}
            weather={weather}
            qualityScaleRef={qualityScaleRef}
          />

          <CameraDirector
            phase={phase}
            activeCar={activeCarObj}
            allCars={activeCars}
            carsStateRef={carsStateRef}
            focusedPlayerId={focusedPlayerId}
            activePlayerGrid={gridPos}
            activeDrawingTip={activeDrawnTipObj}
            track={track}
            cameraMode={cameraMode}
            isPortrait={usePortraitLayout}
            countdownValue={countdownValue}
          />

          <CarScreenProjector
            active={phase === 'racing'}
            carsStateRef={carsStateRef}
            players={players}
            track={track}
            focusedPlayerId={focusedPlayerId}
            projectedCarsRef={projectedCarsRef}
            onFrameProjectedRef={onOverlayFrameRef}
          />

          <PostProcessingEffects
            preset={lightingPreset}
            phase={phase}
            focusSpeed={activeCarObj ? Math.hypot(activeCarObj.vx, activeCarObj.vy) : 0}
            isMobile={isMobileDevice}
            postTier={postTier}
          />

          <FrameGovernorMeter meterRef={governorMeterRef} onTarget={handleGovernorTarget} />

          <ShadowMapFreeze frozen={phaseProfile.freezeShadowMap} refreshKey={sceneLoadKey} />

          <SceneWarmupGate
            key={sceneLoadKey}
            loadKey={sceneLoadKey}
            onWarmed={handleSceneWarmed}
            onReady={handleSceneReady}
          />
        </Canvas>
        </CanvasErrorBoundary>

        {/* Scene loading gate overlay: covers the viewport while the circuit
            builds and only fades once textures are GPU-uploaded, shader
            programs are compiled and driver-ready, and complete frames have
            rendered after that warmup, so the track is never seen appearing
            in layers/phases. Progress follows real milestones: canvas
            created (50%) → warmup done (82%) → post-warmup frames (100%). */}
        {showLoadOverlay && (
          <div
            className={`absolute inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-slate-950 transition-opacity duration-300 ${
              sceneReady ? 'opacity-0 pointer-events-none' : 'opacity-100'
            }`}
            aria-live="polite"
          >
            <div className="text-[10px] sm:text-xs font-mono font-bold tracking-[0.3em] text-cyan-400 uppercase">
              Draw Race
            </div>
            <div className="text-white font-extrabold text-base sm:text-xl text-center px-4">
              {track.name}
            </div>
            <div className="w-48 sm:w-64 h-1.5 bg-slate-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-cyan-400 to-emerald-400 rounded-full transition-all duration-500"
                style={{
                  width: sceneReady
                    ? '100%'
                    : sceneWarmed
                      ? '82%'
                      : sceneBuilt
                        ? '50%'
                        : '20%'
                }}
              />
            </div>
            <div className="text-slate-400 text-[11px] sm:text-xs font-mono">
              {sceneReady
                ? '¡Circuito listo!'
                : sceneWarmed
                  ? 'Últimos ajustes…'
                  : sceneBuilt
                    ? 'Construyendo el circuito…'
                    : 'Preparando la parrilla…'}
            </div>
          </div>
        )}

        {/* Dedicated High-DPI 2D Overlay Canvas Buffer: crisp car identity plates & off-screen directional indicators */}
        <RacingOverlayCanvas
          active={phase === 'racing'}
          cameraMode={cameraMode}
          countdownValue={countdownValue}
          projectedCarsRef={projectedCarsRef}
          onFrameProjectedRef={onOverlayFrameRef}
        />

        {/* 3D TV Broadcast Replay Control Dock (Pause, Slow-Mo 0.25x/0.5x/1x/2x, Restart & Return to Podium) */}
        {phase === 'racing' && isReplaying && (
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 flex flex-wrap items-center justify-center gap-1.5 sm:gap-2 bg-slate-950/95 border border-rose-500/50 px-3 py-2 rounded-2xl shadow-2xl max-w-[96%]">
            <div className="flex items-center gap-1.5 pr-1.5 border-r border-slate-800">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-ping" />
              <span className="text-[10px] sm:text-xs font-mono font-extrabold text-rose-400 tracking-wider uppercase whitespace-nowrap">
                REPETICIÓN TV 3D
              </span>
            </div>

            <button
              onClick={() => {
                const nextPaused = !isReplayPaused;
                setIsReplayPaused(nextPaused);
                isReplayPausedRef.current = nextPaused;
                if (nextPaused) {
                  audio.stopAll();
                }
              }}
              className="flex items-center gap-1 bg-slate-800 hover:bg-slate-700 text-white px-2.5 py-1 rounded-lg text-[10px] sm:text-xs font-mono font-bold cursor-pointer transition-colors"
              title={isReplayPaused ? 'Reanudar repetición' : 'Congelar imagen 3D'}
            >
              {isReplayPaused ? (
                <>
                  <Play className="w-3.5 h-3.5 text-emerald-400 fill-emerald-400" />
                  <span>PLAY</span>
                </>
              ) : (
                <>
                  <Pause className="w-3.5 h-3.5 text-amber-400" />
                  <span>PAUSA</span>
                </>
              )}
            </button>

            <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 p-0.5 rounded-lg">
              {[
                { val: 0.25, label: '0.25x' },
                { val: 0.5, label: '0.5x' },
                { val: 1, label: '1x' },
                { val: 2, label: '2x' }
              ].map((spd) => (
                <button
                  key={spd.val}
                  onClick={() => {
                    setReplaySpeed(spd.val);
                    replaySpeedRef.current = spd.val;
                    audio.playBeep(500 + spd.val * 120, 0.05, 'sine');
                  }}
                  className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold transition-colors cursor-pointer ${
                    replaySpeed === spd.val
                      ? 'bg-cyan-500 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                  title={`Velocidad ${spd.label}`}
                >
                  {spd.label}
                </button>
              ))}
            </div>

            <button
              onClick={() => {
                setIsReplayPaused(false);
                isReplayPausedRef.current = false;
                startRaceCountdown();
              }}
              className="flex items-center gap-1 bg-slate-800 hover:bg-slate-700 text-slate-200 px-2.5 py-1 rounded-lg text-[10px] sm:text-xs font-mono font-bold cursor-pointer transition-colors"
              title="Reiniciar repetición desde la salida"
            >
              <RotateCcw className="w-3.5 h-3.5 text-cyan-400" />
              <span className="hidden sm:inline">Reiniciar</span>
            </button>

            <button
              onClick={() => {
                raceSessionIdRef.current++;
                isRacingRef.current = false;
                audio.stopAll();
                useGameStore.getState().stopReplay();
              }}
              className="flex items-center gap-1 bg-amber-400 hover:bg-amber-300 text-slate-950 px-3 py-1 rounded-lg text-[10px] sm:text-xs font-mono font-extrabold cursor-pointer transition-transform hover:scale-[1.02] whitespace-nowrap"
            >
              <Trophy className="w-3.5 h-3.5" />
              <span>Volver al Podio</span>
            </button>
          </div>
        )}

        {/* Overhead FIA 5-Light Race Countdown Gantry (Elevated at top so it NEVER blocks the cars or track!) */}
        {phase === 'racing' && countdownValue && (
          <div className="absolute top-12 left-1/2 -translate-x-1/2 z-30 pointer-events-none">
            <div className="flex items-center gap-3 bg-slate-950/90 border border-slate-700/90 px-4 py-2 rounded-xl shadow-2xl">
              <div className="flex items-center gap-1.5">
                {[1, 2, 3, 4, 5].map((lightIdx) => {
                  const isGo = countdownValue === '¡YA!';
                  const countNum = parseInt(countdownValue, 10);
                  const litRed =
                    !isGo &&
                    ((countNum === 3 && lightIdx <= 2) ||
                      (countNum === 2 && lightIdx <= 4) ||
                      countNum === 1);
                  return (
                    <div
                      key={lightIdx}
                      className={`w-4 h-4 sm:w-5 sm:h-5 rounded-full border transition-all duration-150 ${
                        isGo
                          ? 'bg-emerald-400 border-emerald-200 shadow-[0_0_12px_#34d399]'
                          : litRed
                            ? 'bg-rose-500 border-rose-300 shadow-[0_0_12px_#f43f5e]'
                            : 'bg-slate-900 border-slate-700'
                      }`}
                    />
                  );
                })}
              </div>
              <div className="h-5 w-px bg-slate-800" />
              <span
                className={`text-lg sm:text-xl font-black font-mono tracking-tight ${
                  countdownValue === '¡YA!' ? 'text-emerald-400' : 'text-white'
                }`}
              >
                {countdownValue}
              </span>
            </div>
          </div>
        )}

        {/* Live Lap Split Notification Banner at Top Center during Multi-Lap Races */}
        {phase === 'racing' && !countdownValue && lapBannerText && (
          <div className="absolute top-14 left-1/2 -translate-x-1/2 z-30 pointer-events-none animate-fadeIn">
            <div className="bg-slate-950/95 border border-amber-400/60 text-amber-300 font-mono font-extrabold text-xs sm:text-sm px-3.5 py-1.5 rounded-xl shadow-2xl whitespace-nowrap flex items-center gap-1.5">
              {lapBannerText.kind === 'final' ? (
                <Bell className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
              ) : (
                <Flag className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
              )}
              {lapBannerText.text}
            </div>
          </div>
        )}

        {/* Pause overlay */}
        {phase === 'racing' && isRacePaused && (
          <div className="absolute inset-0 z-40 flex items-center justify-center bg-slate-950/70 backdrop-blur-[2px]">
            <div className="flex flex-col items-center gap-3 bg-slate-900 border border-slate-700 rounded-2xl px-6 py-5 shadow-2xl">
              <span className="text-white font-black text-lg tracking-wide flex items-center gap-2"><Pause className="w-5 h-5" /> PAUSA</span>
              <button
                type="button"
                onClick={toggleRacePause}
                className={`min-h-[48px] px-6 rounded-xl ${PRIMARY_CTA_CLASS} font-extrabold text-sm flex items-center gap-2 cursor-pointer`}
              >
                <Play className="w-4 h-4 fill-slate-950" /> Seguir corriendo
              </button>
              {canOfferSameLineRematch({
                players,
                totalLaps: useGameStore.getState().totalLaps,
                isReplaying
              }) && (
                <button
                  type="button"
                  onClick={() => {
                    isRacePausedRef.current = false;
                    setIsRacePaused(false);
                    useGameStore.getState().restartWithSameLine();
                  }}
                  className="min-h-[44px] px-5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs flex items-center gap-2 cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" /> Reiniciar con la misma trazada
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  isRacePausedRef.current = false;
                  setIsRacePaused(false);
                  useGameStore.getState().restartToDrawing();
                }}
                className="min-h-[44px] px-5 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-300 font-bold text-xs flex items-center gap-2 cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" /> Reiniciar y volver a dibujar
              </button>
            </div>
          </div>
        )}

        {/* First-run guided tutorial (Fase 2): 2 short steps, skippable,
            never blocks drawing (only the Saltar button takes touches). */}
        {phase === 'drawing' && tutorialStep !== 'done' && (
          <div className="absolute top-14 left-1/2 -translate-x-1/2 z-30 pointer-events-none animate-fadeIn">
            <div className="bg-amber-400 text-slate-950 font-extrabold text-xs sm:text-sm px-4 py-2 rounded-xl shadow-2xl text-center leading-snug max-w-[92vw]">
              {tutorialStep === 'speed' ? (
                <span>
                  ✏️ 1/2 · Dibuja la trazada: cuanto más rápido muevas el dedo, más rápido irá el
                  coche en ese tramo. En las curvas, ve despacio.
                </span>
              ) : (
                <span>
                  🏁 2/2 · Pasa por los sectores S1 → S2 → S3 en orden y cruza la meta para guardar
                  la vuelta.
                </span>
              )}
              <button
                type="button"
                onClick={() => applyTutorialEvent('skipped')}
                className="pointer-events-auto ml-2 align-middle bg-slate-950/85 text-amber-300 font-bold text-[11px] px-2.5 py-1 rounded-lg cursor-pointer"
              >
                Saltar
              </button>
            </div>
          </div>
        )}

        {/* High-Precision SVG Drawing Overlay */}
        {phase === 'drawing' ? (
          <svg
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              cursor: allPlayersReady ? 'default' : 'crosshair',
              touchAction: 'none',
              pointerEvents: 'auto',
              zIndex: 10
            }}
            viewBox={usePortraitLayout ? '0 0 500 800' : '0 0 800 500'}
            preserveAspectRatio="xMidYMid meet"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            id="race-viewport"
          >
            <g
              ref={svgTrackGroupRef}
              transform={usePortraitLayout ? 'translate(500, 0) rotate(90)' : undefined}
            >
              {/* Visual Checkpoint Gates in Drawing Mode */}
              {track.checkpoints.map((cp, idx) => {
                const isCompleted = drawingSectorProgress > idx;
                const isNext = drawingSectorProgress === idx;
                const isErrorTarget =
                  strokeError?.kind === 'missing_checkpoints' &&
                  strokeError.nextCheckpointIndex === idx;
                const midX = (cp.p1.x + cp.p2.x) * 0.5;
                const midY = (cp.p1.y + cp.p2.y) * 0.5;
                return (
                  <g key={`cp-gate-${idx}`}>
                    <line
                      x1={cp.p1.x}
                      y1={cp.p1.y}
                      x2={cp.p2.x}
                      y2={cp.p2.y}
                      stroke={
                        isErrorTarget
                          ? '#f43f5e'
                          : isCompleted
                            ? '#10b981'
                            : isNext
                              ? '#fbbf24'
                              : '#64748b'
                      }
                      strokeWidth={isErrorTarget ? '4.5' : isNext ? '3.2' : '2'}
                      strokeDasharray="5,5"
                      opacity={isCompleted ? 0.55 : isNext || isErrorTarget ? 0.95 : 0.45}
                    />
                    {isErrorTarget && (
                      <circle
                        cx={midX}
                        cy={midY}
                        r="15"
                        fill="none"
                        stroke="#f43f5e"
                        strokeWidth="2"
                        opacity="0.85"
                      />
                    )}
                    <g transform={usePortraitLayout ? `rotate(-90, ${midX}, ${midY})` : undefined}>
                      <circle
                        cx={midX}
                        cy={midY}
                        r="9.5"
                        fill={
                          isErrorTarget
                            ? '#be123c'
                            : isCompleted
                              ? '#065f46'
                              : isNext
                                ? '#f59e0b'
                                : '#1e293b'
                        }
                        stroke={isCompleted ? '#10b981' : '#f8fafc'}
                        strokeWidth="1.5"
                        opacity="0.95"
                      />
                      <text
                        x={midX}
                        y={midY + 3.5}
                        textAnchor="middle"
                        fill={isNext && !isCompleted ? '#090d16' : '#ffffff'}
                        fontSize="9.5"
                        fontWeight="bold"
                        fontFamily="monospace"
                      >
                        S{idx + 1}
                      </text>
                    </g>
                  </g>
                );
              })}

              {/* Always-visible Target Speed Callouts on Corners & Straights so player knows from the start how fast to draw! */}
              {!allPlayersReady &&
                perfectLapGuide.callouts.map((callout, idx) => {
                  const isStraight = callout.type === 'straight';
                  const badgeColor = isStraight ? '#0891b2' : '#059669';
                  const borderColor = isStraight ? '#22d3ee' : '#34d399';
                  return (
                    <g
                      key={`speed-callout-${idx}`}
                      transform={
                        usePortraitLayout
                          ? `rotate(-90, ${callout.x}, ${callout.y})`
                          : undefined
                      }
                      opacity={isDrawing ? 0.55 : 0.92}
                    >
                      <rect
                        x={callout.x - 36}
                        y={callout.y - 9}
                        width="72"
                        height="18"
                        rx="5"
                        fill="#090d16"
                        fillOpacity="0.88"
                        stroke={borderColor}
                        strokeWidth="1.2"
                      />
                      <circle
                        cx={callout.x - 27}
                        cy={callout.y}
                        r="3"
                        fill={badgeColor}
                      />
                      <text
                        x={callout.x + 3}
                        y={callout.y + 3.2}
                        textAnchor="middle"
                        fill="#f8fafc"
                        fontSize="8"
                        fontWeight="bold"
                        fontFamily="monospace"
                      >
                        {callout.label}
                      </text>
                    </g>
                  );
                })}

              {/* Interactive Perfect Lap Demonstration Overlay + Animated Ghost Car */}
              {showPerfectLap && perfectLapGuide.perfectPath.length > 1 && (
                <g opacity={isDrawing ? 0.55 : 0.95}>
                  {perfectLapGuide.perfectPath.slice(1).map((pt, idx) => {
                    const p1 = perfectLapGuide.perfectPath[idx];
                    const isFast = pt.speed >= 7.2;
                    const isMed = pt.speed >= 5.6 && pt.speed < 7.2;
                    const segColor = isFast ? '#22d3ee' : isMed ? '#10b981' : '#f59e0b';
                    return (
                      <line
                        key={`perf-lap-seg-${idx}`}
                        x1={p1.x}
                        y1={p1.y}
                        x2={pt.x}
                        y2={pt.y}
                        stroke={segColor}
                        strokeWidth="3.8"
                        strokeDasharray="6,4"
                        strokeLinecap="round"
                      />
                    );
                  })}

                  {/* Animated Ghost Cursor showing real-time ideal drawing speed */}
                  {ghostCursorData && (
                    <g>
                      <circle
                        cx={ghostCursorData.x}
                        cy={ghostCursorData.y}
                        r="12"
                        fill={ghostCursorData.isCornerSlow ? '#10b981' : '#22d3ee'}
                        opacity="0.28"
                      />
                      <g
                        transform={`translate(${ghostCursorData.x}, ${ghostCursorData.y}) rotate(${ghostCursorData.angleDeg})`}
                      >
                        <rect
                          x="-8"
                          y="-4.5"
                          width="16"
                          height="9"
                          rx="3"
                          fill={ghostCursorData.isCornerSlow ? '#10b981' : '#06b6d4'}
                          stroke="#ffffff"
                          strokeWidth="1.5"
                        />
                      </g>
                      <g
                        transform={
                          usePortraitLayout
                            ? `rotate(-90, ${ghostCursorData.x}, ${ghostCursorData.y})`
                            : undefined
                        }
                      >
                        <rect
                          x={ghostCursorData.x - 35}
                          y={ghostCursorData.y - 26}
                          width="70"
                          height="15"
                          rx="4"
                          fill="#090d16"
                          stroke={ghostCursorData.isCornerSlow ? '#34d399' : '#22d3ee'}
                          strokeWidth="1.2"
                        />
                        <text
                          x={ghostCursorData.x}
                          y={ghostCursorData.y - 16}
                          textAnchor="middle"
                          fill={ghostCursorData.isCornerSlow ? '#6ee7b7' : '#67e8f9'}
                          fontSize="8.5"
                          fontWeight="bold"
                          fontFamily="monospace"
                        >
                          👻 {ghostCursorData.kmh} km/h
                        </text>
                      </g>
                    </g>
                  )}
                </g>
              )}

              {/* Start/Finish Line in SVG (rose when the preserved stroke failed at the finish) */}
              <line
                x1={track.startLine.p1.x}
                y1={track.startLine.p1.y}
                x2={track.startLine.p2.x}
                y2={track.startLine.p2.y}
                stroke={
                  strokeError?.kind === 'reverse_finish' || strokeError?.kind === 'no_finish'
                    ? '#f43f5e'
                    : drawingSectorProgress >= track.checkpoints.length
                      ? '#10b981'
                      : '#ffffff'
                }
                strokeWidth={
                  strokeError?.kind === 'reverse_finish' || strokeError?.kind === 'no_finish'
                    ? '5.5'
                    : drawingSectorProgress >= track.checkpoints.length
                      ? '5'
                      : '3.5'
                }
                strokeDasharray="6,4"
                opacity="0.9"
              />

              {/* Direction Arrow at Current Lap Start Anchor */}
              {activePlayer && !hasDrawnPoints && !isDrawingBlockedByReady && (
                <g
                  transform={`translate(${
                    currentStartAnchor.x + Math.cos(currentStartAnchor.angle) * 34
                  }, ${
                    currentStartAnchor.y + Math.sin(currentStartAnchor.angle) * 34
                  }) rotate(${(currentStartAnchor.angle * 180) / Math.PI})`}
                  opacity="0.9"
                >
                  <path d="M -8 -5 L 6 0 L -8 5 Z" fill="#fbbf24" />
                </g>
              )}

              {/* Saved Per-Lap Paths: distinct reference trails while drawing + full tactical inspection when ready */}
              {players.map((p) => {
                const playerLaps =
                  p.lapPaths && p.lapPaths.length > 0
                    ? p.lapPaths
                    : p.drawnPath.length > 1
                      ? [p.drawnPath]
                      : [];
                if (playerLaps.length === 0) return null;

                const lapTintPalette = ['#38bdf8', '#a78bfa', '#fbbf24', '#34d399', '#fb7185'];
                const isOwnCompleted =
                  isDrawingBlockedByReady && !p.isAI && p.id === completedHumanPlayer?.id;

                return (
                  <g key={`saved-laps-${p.id}`}>
                    {playerLaps.map((lapPath, lapIdx) => {
                      if (!lapPath || lapPath.length < 2) return null;
                      // Hide the lap currently being redrawn so the user has a clean slate
                      if (redrawLapTarget === lapIdx && p.id === activePlayer?.id) return null;

                      const isInspectedLap =
                        isOwnCompleted && lapIdx === safeInspectLapIndex && completedSafetyReport;

                      if (isInspectedLap && completedSafetyReport) {
                        return (
                          <g key={`completed-tactical-${p.id}-v${lapIdx}`}>
                            {lapPath.slice(1).map((pt, idx) => {
                              const p1 = lapPath[idx];
                              const segInfo = completedSafetyReport.segments[idx];
                              const segColor = segInfo
                                ? getSegmentSafetyColor(segInfo.status)
                                : p.color || carStats[p.carType].color;
                              return (
                                <line
                                  key={`comp-seg-${idx}`}
                                  x1={p1.x}
                                  y1={p1.y}
                                  x2={pt.x}
                                  y2={pt.y}
                                  stroke={segColor}
                                  strokeWidth={
                                    segInfo?.status === 'danger_overspeed' ? '6' : '4.5'
                                  }
                                  strokeLinecap="round"
                                  opacity="0.92"
                                />
                              );
                            })}
                            {completedSafetyReport.dangerZones.map((dz, dzIdx) => (
                              <g
                                key={`comp-dz-${dzIdx}`}
                                transform={
                                  usePortraitLayout ? `rotate(-90, ${dz.x}, ${dz.y})` : undefined
                                }
                              >
                                <circle
                                  cx={dz.x}
                                  cy={dz.y}
                                  r="11"
                                  fill="#881337"
                                  stroke="#f43f5e"
                                  strokeWidth="2"
                                />
                                <text
                                  x={dz.x}
                                  y={dz.y + 4}
                                  textAnchor="middle"
                                  fill="#ffffff"
                                  fontSize="11"
                                  fontWeight="bold"
                                  fontFamily="monospace"
                                >
                                  !
                                </text>
                              </g>
                            ))}
                          </g>
                        );
                      }

                      // Reference trail for previously saved laps (distinct tint per lap!)
                      const refColor =
                        p.id === activePlayer?.id || !p.isAI
                          ? lapTintPalette[lapIdx % lapTintPalette.length]
                          : p.color || carStats[p.carType].color;
                      const labelPt = lapPath[Math.min(lapPath.length - 1, Math.floor(lapPath.length * (0.2 + lapIdx * 0.08)))];
                      return (
                        <g key={`saved-lap-ref-${p.id}-v${lapIdx}`}>
                          <path
                            d={`M ${lapPath.map((pt) => `${pt.x} ${pt.y}`).join(' L ')}`}
                            fill="none"
                            stroke={refColor}
                            strokeWidth="2.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            opacity={isOwnCompleted ? 0.34 : 0.42}
                            strokeDasharray="6,6"
                          />
                          {labelPt && totalLaps > 1 && (
                            <g
                              transform={
                                usePortraitLayout
                                  ? `rotate(-90, ${labelPt.x}, ${labelPt.y})`
                                  : undefined
                              }
                            >
                              <circle
                                cx={labelPt.x}
                                cy={labelPt.y}
                                r="8.5"
                                fill="#090d16"
                                stroke={refColor}
                                strokeWidth="1.5"
                                opacity="0.9"
                              />
                              <text
                                x={labelPt.x}
                                y={labelPt.y + 3}
                                textAnchor="middle"
                                fill={refColor}
                                fontSize="8"
                                fontWeight="bold"
                                fontFamily="monospace"
                              >
                                V{lapIdx + 1}
                              </text>
                            </g>
                          )}
                        </g>
                      );
                    })}
                  </g>
                );
              })}

              {/* Starting Anchor Beacon centered on current lap start (Grid for V1, Finish Exit for V2..N) */}
              {activePlayer && !hasDrawnPoints && !isDrawingBlockedByReady && (
                <g>
                  <circle
                    cx={currentStartAnchor.x}
                    cy={currentStartAnchor.y}
                    r="26"
                    fill={
                      activeDrawingLapNumber > 1
                        ? '#fbbf24'
                        : activePlayer.color || carStats[activePlayer.carType].color
                    }
                    opacity="0.26"
                  />
                  <circle
                    cx={currentStartAnchor.x}
                    cy={currentStartAnchor.y}
                    r="16"
                    fill="none"
                    stroke={
                      activeDrawingLapNumber > 1
                        ? '#fbbf24'
                        : activePlayer.color || carStats[activePlayer.carType].color
                    }
                    strokeWidth="2.5"
                  />
                  <circle
                    cx={currentStartAnchor.x}
                    cy={currentStartAnchor.y}
                    r="6"
                    fill="#ffffff"
                    stroke={
                      activeDrawingLapNumber > 1
                        ? '#f59e0b'
                        : activePlayer.color || carStats[activePlayer.carType].color
                    }
                    strokeWidth="2"
                  />
                  {totalLaps > 1 && (
                    <g
                      transform={
                        usePortraitLayout
                          ? `rotate(-90, ${currentStartAnchor.x}, ${currentStartAnchor.y - 24})`
                          : undefined
                      }
                    >
                      <rect
                        x={currentStartAnchor.x - 18}
                        y={currentStartAnchor.y - 33}
                        width="36"
                        height="14"
                        rx="4"
                        fill="#090d16"
                        stroke="#fbbf24"
                        strokeWidth="1.2"
                      />
                      <text
                        x={currentStartAnchor.x}
                        y={currentStartAnchor.y - 23}
                        textAnchor="middle"
                        fill="#fde68a"
                        fontSize="8.5"
                        fontWeight="bold"
                        fontFamily="monospace"
                      >
                        V{activeDrawingLapNumber}/{totalLaps}
                      </text>
                    </g>
                  )}
                </g>
              )}

              {/* Active drawing-in-progress lines colored by Tactical Corner vs Straightaway Safety */}
              {drawnPoints.slice(1).map((pt, idx) => {
                const p1 = drawnPoints[idx];
                const p2 = pt;
                const segInfo = activeDrawingSafety?.segments[idx];
                const color = segInfo
                  ? getSegmentSafetyColor(segInfo.status)
                  : '#10b981';
                const isDanger = segInfo?.status === 'danger_overspeed';
                return (
                  <line
                    key={`draw-seg-${idx}`}
                    x1={p1.x}
                    y1={p1.y}
                    x2={p2.x}
                    y2={p2.y}
                    stroke={color}
                    strokeWidth={isDanger ? 6.5 : 4.2 + p2.speed * 0.35}
                    strokeLinecap="round"
                  />
                );
              })}

              {/* Live Danger Markers while drawing if the player entered a curve too fast */}
              {activeDrawingSafety?.dangerZones.map((dz, dzIdx) => (
                <g
                  key={`live-dz-${dzIdx}`}
                  transform={usePortraitLayout ? `rotate(-90, ${dz.x}, ${dz.y})` : undefined}
                >
                  <circle
                    cx={dz.x}
                    cy={dz.y}
                    r="10"
                    fill="#be123c"
                    stroke="#fda4af"
                    strokeWidth="2"
                  />
                  <text
                    x={dz.x}
                    y={dz.y + 3.8}
                    textAnchor="middle"
                    fill="#ffffff"
                    fontSize="10.5"
                    fontWeight="bold"
                    fontFamily="monospace"
                  >
                    !
                  </text>
                </g>
              ))}

              {/* Dibujo indulgente: marcador del error sobre el final del
                  trazo conservado — desde aquí se sigue dibujando. */}
              {strokeError && drawnPoints.length > 1 && (
                <g
                  transform={
                    usePortraitLayout
                      ? `rotate(-90, ${drawnPoints[drawnPoints.length - 1].x}, ${drawnPoints[drawnPoints.length - 1].y})`
                      : undefined
                  }
                >
                  <circle
                    cx={drawnPoints[drawnPoints.length - 1].x}
                    cy={drawnPoints[drawnPoints.length - 1].y}
                    r="11"
                    fill="#be123c"
                    stroke="#fda4af"
                    strokeWidth="2"
                  />
                  <text
                    x={drawnPoints[drawnPoints.length - 1].x}
                    y={drawnPoints[drawnPoints.length - 1].y + 3.8}
                    textAnchor="middle"
                    fill="#ffffff"
                    fontSize="11"
                    fontWeight="bold"
                    fontFamily="monospace"
                  >
                    !
                  </text>
                </g>
              )}
            </g>
          </svg>
        ) : (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              cursor: 'default',
              touchAction: 'none'
            }}
            id="race-viewport"
          />
        )}

        {/* Ready-to-Race Fullscreen Launch Banner with Per-Lap Tactical Selector & Analysis! */}
        {phase === 'drawing' && isDrawingBlockedByReady && (
          <div className="absolute inset-x-3 bottom-4 flex flex-col gap-2 bg-slate-950/95 border border-emerald-500/40 p-3.5 rounded-2xl shadow-2xl z-30 max-w-md mx-auto">
            {/* Per-Lap Selector Tabs when racing more than 1 lap */}
            {completedHumanLaps.length > 1 && (
              <div className="flex items-center justify-between gap-1.5 pb-1 border-b border-slate-800/80">
                <span className="text-[10px] font-mono text-slate-400 font-bold uppercase tracking-wider shrink-0">
                  Trazadas ({completedHumanLaps.length}V):
                </span>
                <div className="flex items-center gap-1 overflow-x-auto">
                  {completedHumanLaps.map((_, idx) => (
                    <button
                      key={`inspect-lap-${idx}`}
                      type="button"
                      onClick={() => {
                        haptics.lightTap();
                        setInspectLapIndex(idx);
                      }}
                      className={`px-2 py-1 rounded-md text-[10px] font-mono font-extrabold transition-all cursor-pointer ${
                        safeInspectLapIndex === idx
                          ? 'bg-cyan-500 text-slate-950 shadow'
                          : 'bg-slate-900 border border-slate-800 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      V{idx + 1}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    haptics.lightTap();
                    setRedrawLapTarget(safeInspectLapIndex);
                    setDrawingError(null);
                    setLapSavedNotice(
                      `Dibuja de nuevo la Vuelta ${safeInspectLapIndex + 1} desde la meta`
                    );
                  }}
                  className="text-[10px] font-mono font-bold text-amber-300 hover:text-amber-200 bg-amber-500/10 border border-amber-500/30 px-2 py-1 rounded-md cursor-pointer whitespace-nowrap shrink-0"
                  title={`Volver a dibujar solo la Vuelta ${safeInspectLapIndex + 1}`}
                >
                  Editar V{safeInspectLapIndex + 1}
                </button>
              </div>
            )}

            {completedSafetyReport && (
              <div
                className={`flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl border text-[11px] font-mono ${
                  completedSafetyReport.dangerZones.length > 0
                    ? 'bg-rose-950/70 border-rose-500/40 text-rose-200'
                    : 'bg-emerald-950/60 border-emerald-500/30 text-emerald-200'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  {completedSafetyReport.dangerZones.length > 0 ? (
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  )}
                  <span className="font-bold">
                    {completedHumanLaps.length > 1 ? `V${safeInspectLapIndex + 1}: ` : ''}
                    {completedSafetyReport.dangerZones.length > 0
                      ? `${completedSafetyReport.dangerZones.length} curva(s) rápidas`
                      : 'Frenada en curvas óptima'}
                  </span>
                </div>
                <span className="font-extrabold shrink-0">
                  Control: {completedSafetyReport.safetyScore}%
                </span>
              </div>
            )}
            <div className="flex flex-col sm:flex-row items-center justify-center gap-2">
              <button
                onClick={() => {
                  haptics.countdownGo();
                  audio.playBeep(880, 0.15, 'sine');
                  if (onStartRace) {
                    onStartRace();
                  } else {
                    useGameStore.getState().setPhase('racing');
                  }
                }}
                className={`w-full sm:w-auto flex-1 flex items-center justify-center gap-2 ${PRIMARY_CTA_CLASS} font-extrabold py-2.5 px-5 min-h-[44px] rounded-xl shadow-lg transition-all text-sm cursor-pointer whitespace-nowrap`}
              >
                <Play className="w-4 h-4 fill-slate-950" />
                ¡COMENZAR LA CARRERA!
              </button>
              <button
                onClick={handleRedrawCompleted}
                className="w-full sm:w-auto flex items-center justify-center gap-1.5 bg-slate-800 hover:bg-slate-700 active:scale-[0.98] text-slate-200 font-bold py-2.5 px-4 min-h-[42px] rounded-xl text-xs cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {completedHumanLaps.length > 1 ? 'Repetir Todas' : 'Repetir Trazada'}
              </button>
            </div>
          </div>
        )}

        {/* Optional Help Modal */}
        {phase === 'drawing' && showGuide && !isDrawing && (
          <div className="absolute top-14 left-3 right-3 max-w-lg mx-auto max-h-[calc(100%-4rem)] overflow-y-auto bg-slate-950/95 text-white text-xs p-3.5 rounded-xl flex items-start gap-2.5 shadow-2xl border border-slate-700 z-30">
            <HelpCircle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
            <div className="flex-1">
              <p className="font-bold text-amber-300">Trazado Independiente por Vuelta · Física Real F1</p>
              <p className="text-slate-200 mt-0.5 text-[11px]">
                • <strong>Cada vuelta guarda su propia línea:</strong> Puedes dibujar todas las vueltas del tirón sin levantar el dedo al cruzar meta, o levantar tras cada vuelta y dibujar la siguiente con otra estrategia.
              </p>
              <p className="text-slate-200 mt-0.5 text-[11px]">
                • <strong>Indicadores en pista y «Vuelta Perfecta»:</strong> Sigue las velocidades óptimas (<span className="text-cyan-400 font-bold">RECTA km/h</span> y <span className="text-emerald-400 font-bold">CURVA km/h</span>) para no perder agarre.
              </p>
              <p className="text-rose-300 text-[10px] mt-1 font-semibold">
                ⚠️ Si entras pasado de velocidad en una curva, la fuerza centrífuga abrirá tu trayectoria hacia el piano o la grava.
              </p>
            </div>
            <button
              onClick={() => setShowGuide(false)}
              className="text-[10px] bg-slate-800 hover:bg-slate-700 text-white font-bold px-2.5 py-1 rounded-md cursor-pointer"
            >
              Cerrar
            </button>
          </div>
        )}

      </div>

      {/* Banda de avisos EN FLUJO (errores de dibujo, vuelta guardada y error
          persistente del trazo conservado). Antes vivían como overlay
          absoluto (top-14) dentro del viewport y en viewports cortos —el
          iframe del portfolio— tapaban los botones superiores y hasta el
          botón «¡COMENZAR LA CARRERA!». En flujo, entre el viewport y el
          dock, desplazan el contenido y NUNCA cubren un control ni el CTA,
          a cualquier altura de pantalla. */}
      {(drawingError || (lapSavedNotice && phase === 'drawing') || (strokeError && phase === 'drawing')) && (
        <div className="w-full mt-1.5 shrink-0">
          {drawingError ? (
            <div className="flex items-center gap-2 bg-rose-950/95 border border-rose-700 text-rose-100 px-3.5 py-2 rounded-lg text-[11px] sm:text-xs shadow-xl">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
              <p className="font-sans font-semibold leading-tight">{drawingError}</p>
            </div>
          ) : strokeError && phase === 'drawing' ? (
            /* Dibujo indulgente: aviso PERSISTENTE del error del trazo
               conservado (sigue visible cuando el toast temporal caduca,
               hasta corregirlo o borrar el trazo). */
            <div className="flex items-center gap-2 bg-rose-950/95 border border-rose-700 text-rose-100 px-3.5 py-2 rounded-lg text-[11px] sm:text-xs shadow-xl">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
              <p className="font-sans font-semibold leading-tight">
                TRAZO CONSERVADO CON ERROR: {strokeError.message}
              </p>
            </div>
          ) : lapSavedNotice && phase === 'drawing' ? (
            <div className="flex items-center gap-2 bg-emerald-950/95 border border-emerald-500/60 text-emerald-100 px-3.5 py-2 rounded-lg text-[11px] sm:text-xs shadow-xl">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
              <p className="font-sans font-semibold leading-tight">{lapSavedNotice}</p>
            </div>
          ) : null}
        </div>
      )}

      {/* Unified Bottom Telemetry & Controls Dock */}
      <div className="w-full mt-1.5 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs z-10 shadow-xl shrink-0">
        {/* Left side: Turn / Focused Car status */}
        <div className="flex items-center gap-2">
          <span
            className="inline-flex rounded-full h-2.5 w-2.5 shrink-0"
            style={{
              backgroundColor:
                phase === 'drawing'
                  ? activePlayer
                    ? activePlayer.color || carStats[activePlayer.carType].color
                    : '#10b981'
                  : activeCarObj
                    ? (() => {
                        const focused = players.find((p) => p.id === activeCarObj.playerId);
                        return focused
                          ? focused.color || carStats[focused.carType].color
                          : '#10b981';
                      })()
                    : '#10b981'
            }}
          />
          <span className="font-bold text-white text-xs whitespace-nowrap">
            {phase === 'drawing'
              ? isDrawingBlockedByReady
                ? `¡${totalLaps} ${totalLaps === 1 ? 'Vuelta Lista' : 'Vueltas Listas'}!`
                : redrawLapTarget !== null
                  ? `Editando V${redrawLapTarget + 1}/${totalLaps}`
                  : `${activePlayer?.name || 'Piloto'} · V${activeDrawingLapNumber}/${totalLaps}`
              : `${players.find((p) => p.id === activeCarObj?.playerId)?.name || 'Carrera'}`}
          </span>
          {/* Sector progress during drawing (in-flow: it used to be a pill
              floating over the track, hiding track labels like «RECTA 359») */}
          {phase === 'drawing' && !isDrawingBlockedByReady && (
            <span
              className="font-mono font-bold text-cyan-300 bg-slate-900 border border-cyan-500/40 rounded-md px-1.5 py-0.5 text-[11px] whitespace-nowrap"
              title="Sectores superados en esta vuelta"
            >
              S{drawingSectorProgress}/{track.checkpoints.length}
            </span>
          )}
        </div>

        {/* Middle: Live Speedometer / Tactical Corner Coaching */}
        <div className="flex items-center gap-2 bg-slate-900 border border-slate-800 px-3 py-1 rounded-lg flex-1 max-w-lg justify-center min-w-[180px]">
          {phase === 'drawing' ? (
            hasDrawnPoints && activeSpeed !== null ? (
              <span
                className="flex items-center gap-1.5 text-[11px] sm:text-xs font-extrabold font-mono transition-colors truncate"
                style={{ color: getSegmentSafetyColor(activeSafetyStatus) }}
              >
                {(() => {
                  const msg = getLiveTacticalMessage(activeSafetyStatus, activeSpeed, activeMaxSafeSpeed);
                  return (
                    <>
                      <TacticalIcon icon={msg.icon} className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{msg.text}</span>
                    </>
                  );
                })()}
              </span>
            ) : isDrawingBlockedByReady ? (
              <span className="text-[11px] text-emerald-400 font-bold leading-snug text-center">
                Revisa cada vuelta (V1..V{totalLaps}) o pulsa ¡COMENZAR!
              </span>
            ) : activeDrawingLapNumber > 1 ? (
              <p className="text-[11px] text-amber-300 font-semibold text-center leading-snug">
                Dibuja la Vuelta {activeDrawingLapNumber}/{totalLaps} desde la línea de meta
              </p>
            ) : (
              <p className="text-[11px] text-amber-400 font-semibold text-center leading-snug">
                {totalLaps > 1
                  ? `Dibuja las ${totalLaps} vueltas seguidas o vuelta a vuelta`
                  : 'Mira las velocidades en pista o pulsa «Vuelta Perfecta»'}
              </p>
            )
          ) : (
            <div className="flex items-center gap-2.5 sm:gap-3 font-mono text-xs tabular-nums">
              {/* Pro F1 10-LED RPM Shift Light Bar */}
              <div className="hidden xs:flex items-center gap-0.5 bg-slate-950 px-1.5 py-1 rounded border border-slate-800">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((led) => {
                  const gearFloor = (focusedGear - 1) * 43;
                  const rpmRatio =
                    focusedSpeedKmh > 10
                      ? Math.min(1, Math.max(0.2, (focusedSpeedKmh - gearFloor) / 43))
                      : 0;
                  const isLit = focusedSpeedKmh > 15 && led <= Math.ceil(rpmRatio * 10);
                  const ledColor =
                    led <= 4
                      ? 'bg-emerald-400 shadow-[0_0_5px_#34d399]'
                      : led <= 7
                        ? 'bg-rose-500 shadow-[0_0_5px_#f43f5e]'
                        : 'bg-cyan-400 shadow-[0_0_6px_#22d3ee]';
                  return (
                    <span
                      key={led}
                      className={`w-1.5 h-2.5 rounded-[1px] transition-colors ${
                        isLit ? ledColor : 'bg-slate-800'
                      }`}
                    />
                  );
                })}
              </div>

              <span className="text-cyan-400 font-extrabold">{focusedSpeedKmh} km/h</span>
              <span className="text-slate-700">·</span>
              <span className="bg-slate-950 border border-amber-500/40 text-amber-400 font-black px-1.5 py-0.5 rounded text-[11px]">
                {focusedGear}ª
              </span>
              <span className="bg-slate-950 border border-slate-800 text-slate-300 font-bold px-1.5 py-0.5 rounded text-[11px]">
                V{Math.min(totalLaps, activeCarObj?.lap || 1)}/{totalLaps}
              </span>
              <span
                className="bg-slate-950 border border-slate-800 text-emerald-400 font-bold px-1.5 py-0.5 rounded text-[11px] hidden sm:inline"
                title="Salud y agarre de los neumáticos Pirelli"
              >
                <LifeBuoy className="w-3 h-3 inline -mt-0.5" /> {Math.round(activeCarObj?.tireHealth ?? 100)}%
              </span>
              <span
                className="bg-slate-950 border border-slate-800 text-cyan-300 font-bold px-1.5 py-0.5 rounded text-[11px] hidden sm:inline"
                title="Batería Híbrida ERS MGU-K"
              >
                <BatteryCharging className="w-3 h-3 inline -mt-0.5" /> {Math.round(activeCarObj?.ersBattery ?? 100)}%
              </span>
              {(activeCarObj?.chassisHealth ?? 100) < 99 && (
                <span
                  className={`bg-slate-950 border font-bold px-1.5 py-0.5 rounded text-[11px] ${
                    (activeCarObj?.chassisHealth ?? 100) < 70
                      ? 'border-rose-500/50 text-rose-400'
                      : 'border-amber-500/40 text-amber-300'
                  }`}
                  title="Integridad aerodinámica y estructural del chasis (abolladuras por impacto)"
                >
                  <Wrench className="w-3 h-3 inline -mt-0.5" /> {Math.round(activeCarObj?.chassisHealth ?? 100)}%
                </span>
              )}
              <span className="text-slate-700 hidden md:inline">·</span>
              <span
                className={`hidden md:inline font-bold text-[11px] ${
                  activeCarObj?.offTrack
                    ? 'text-rose-400'
                    : (activeCarObj?.overspeedTimer || 0) > 0
                      ? 'text-amber-400'
                      : activeCarObj?.isDrifting
                        ? 'text-amber-300'
                        : activeCarObj?.slipstreamActive || activeCarObj?.drsActive
                          ? 'text-cyan-400'
                          : 'text-emerald-400'
                }`}
              >
                {(activeCarObj?.offTrack || (activeCarObj?.overspeedTimer || 0) > 0) && (
                  <AlertTriangle className="w-3.5 h-3.5 inline -mt-0.5 mr-1" />
                )}
                {!activeCarObj?.offTrack && (activeCarObj?.overspeedTimer || 0) <= 0 && (activeCarObj?.slipstreamActive || activeCarObj?.drsActive) && (
                  <Zap className="w-3.5 h-3.5 inline -mt-0.5 mr-1" />
                )}
                {activeCarObj?.offTrack
                  ? 'GRAVA (-56%)'
                  : (activeCarObj?.overspeedTimer || 0) > 0
                    ? 'SUBVIRAJE'
                    : activeCarObj?.slipstreamActive
                      ? 'DRS + REBUFO'
                      : activeCarObj?.drsActive
                        ? 'DRS ABIERTO'
                        : 'AGARRE ÓPTIMO'}
              </span>
            </div>
          )}
        </div>

        {/* Right side: Action Buttons & Live F1 Pit-Wall Strategy Modes (Thumb-friendly >= 38px targets for Android & iPhone) */}
        <div className="flex flex-wrap gap-1.5 items-center justify-end shrink-0 w-full sm:w-auto">
          {phase === 'racing' && !isReplaying && (
            <div
              className="flex flex-1 sm:flex-initial items-center gap-1 bg-slate-900 border border-slate-800 p-0.5 rounded-lg"
              title="Estrategia en tiempo real: Ataque ERS (+potencia), Ritmo GP (equilibrado) o Cuidar Gomas (+agarre en curva)"
            >
              {[
                { id: 'attack' as PaceStrategyMode, label: 'ATAQUE', Icon: Zap, activeCls: 'bg-rose-500 text-white' },
                { id: 'balanced' as PaceStrategyMode, label: 'RITMO', Icon: Scale, activeCls: 'bg-cyan-500 text-slate-950' },
                { id: 'conserve' as PaceStrategyMode, label: 'GOMAS', Icon: LifeBuoy, activeCls: 'bg-emerald-500 text-slate-950' }
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setPaceMode(m.id);
                    paceModeRef.current = m.id;
                    haptics.lightTap();
                    audio.playBeep(m.id === 'attack' ? 780 : m.id === 'conserve' ? 460 : 600, 0.05, 'sine');
                  }}
                  className={`flex-1 sm:flex-initial px-2.5 py-2 sm:py-1 min-h-[36px] sm:min-h-0 rounded text-[11px] font-mono font-extrabold transition-all active:scale-95 cursor-pointer whitespace-nowrap flex items-center justify-center gap-1 ${
                    paceMode === m.id ? m.activeCls : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <m.Icon className="w-3.5 h-3.5 shrink-0" />
                  {m.label}
                </button>
              ))}
            </div>
          )}

          {phase === 'drawing' && (
            <button
              onClick={() => {
                haptics.lightTap();
                audio.playBeep(showPerfectLap ? 480 : 760, 0.07, 'sine');
                setShowPerfectLap((prev) => !prev);
                setGhostFloatIdx(0);
              }}
              className={`flex items-center justify-center gap-1 border text-[11px] font-bold px-2.5 py-2 sm:py-1 min-h-[38px] sm:min-h-0 rounded-lg cursor-pointer transition-all active:scale-95 whitespace-nowrap ${
                showPerfectLap
                  ? 'bg-emerald-950/90 border-emerald-500 text-emerald-300'
                  : 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-emerald-400'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Vuelta Perfecta
            </button>
          )}

          {phase === 'drawing' && (
            <button
              onClick={() => {
                haptics.lightTap();
                audio.playBeep(550, 0.07, 'sine');
                setShowGuide(!showGuide);
              }}
              className="flex items-center justify-center gap-1 bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 text-[11px] font-bold px-2.5 py-2 sm:py-1 min-h-[38px] sm:min-h-0 rounded-lg cursor-pointer transition-all active:scale-95 whitespace-nowrap"
            >
              <HelpCircle className="w-3.5 h-3.5 text-amber-400" />
              Guía
            </button>
          )}

          {phase === 'drawing' && redrawLapTarget !== null && (
            <button
              onClick={() => {
                haptics.lightTap();
                handleClear();
                setRedrawLapTarget(null);
              }}
              className="flex items-center justify-center gap-1 bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-bold px-3 py-2 sm:py-1 min-h-[38px] sm:min-h-0 rounded-lg transition-all active:scale-95 cursor-pointer whitespace-nowrap"
            >
              Cancelar V{redrawLapTarget + 1}
            </button>
          )}

          {phase === 'drawing' &&
            redrawLapTarget === null &&
            !isDrawingBlockedByReady &&
            activePlayerSavedLaps.length > 0 &&
            !hasDrawnPoints && (
              <button
                onClick={() => {
                  haptics.lightTap();
                  handleUndoLastLap();
                }}
                className="flex items-center justify-center gap-1 bg-amber-600/90 hover:bg-amber-600 text-slate-950 text-[11px] font-extrabold px-3 py-2 sm:py-1 min-h-[38px] sm:min-h-0 rounded-lg transition-all active:scale-95 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Deshacer V{activePlayerSavedLaps.length}
              </button>
            )}

          {phase === 'drawing' && hasDrawnPoints && (
            <button
              onClick={() => {
                haptics.lightTap();
                handleClear();
              }}
              className="flex items-center justify-center gap-1 bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold px-3 py-2 sm:py-1 min-h-[38px] sm:min-h-0 rounded-lg transition-all active:scale-95 cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Borrar
            </button>
          )}

          {phase === 'racing' && (
            <button
              onClick={() => {
                haptics.lightTap();
                cycleCameraMode();
              }}
              className="flex items-center justify-center gap-1 bg-slate-900 hover:bg-slate-800 border border-slate-700 text-cyan-400 text-[11px] font-bold px-3 py-2 sm:py-1 min-h-[36px] sm:min-h-0 rounded-lg cursor-pointer transition-all active:scale-95 whitespace-nowrap"
            >
              <Camera className="w-3.5 h-3.5" />
              Vista
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
