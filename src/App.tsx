import { Suspense, lazy, useEffect, useRef } from 'react';
import { useGameStore, CAR_STATS } from './store/gameStore';
import { TRACKS } from './utils/tracks';
import { GameUI } from './components/GameUI';
import { OfflineIndicator } from './components/PWAControls';
import { audio } from './utils/audio';
import { scheduleChunkPrefetch } from './utils/prefetch';
import { isDemoMode } from './utils/demoMode';

// Code-splitting (Fase 6): GameCanvas is the ONLY entry point to three.js /
// R3F / drei in the whole graph (verified: `three` is imported solely by
// GameCanvas and components/ThreeGame/*), and it only mounts in the
// drawing/racing phases. Loading it lazily keeps the whole 3D stack out of
// the first paint: the menu boots without it, and entering a race downloads
// the chunk behind this Suspense fallback — after which GameCanvas' own
// SceneWarmupGate takes over exactly as before (the gate lives INSIDE the
// chunk, so the split cannot leave it without a compiled scene).
const importGameCanvas = () => import('./components/GameCanvas');
const GameCanvas = lazy(() =>
  importGameCanvas().then((m) => ({ default: m.GameCanvas }))
);

export default function App() {
  const {
    phase,
    selectedTrack,
    gameMode,
    players,
    activePlayerIndex,
    raceResults,
    setPhase,
    setSelectedTrack,
    setGameMode,
    setupPlayers,
    setDrawnPath,
    setRaceResults,
    restartGame
  } = useGameStore();

  // Impacto inicial (medido en la auditoría §42): el chunk 3D empezaba a
  // descargarse solo al tocar «¡JUGAR YA!», y la espera de red+parseo caía
  // entera tras el toque. Mientras el visitante lee el menú, el chunk se
  // descarga en tiempo ocioso; al tocar, React.lazy resuelve desde caché.
  // No monta el componente ni cambia ningún comportamiento.
  useEffect(() => {
    if (phase === 'menu' || phase === 'car_selection') {
      scheduleChunkPrefetch(importGameCanvas);
    }
  }, [phase]);

  // Modo demo (?demo=1): la URL de la demo del portfolio entra directa a la
  // fase de dibujo (Óvalo, solo, 1 vuelta), sin pasar por el menú. Se
  // resuelve una sola vez al montar; sin el parámetro esta rama no corre y
  // el arranque es exactamente el de siempre.
  const demoCheckedRef = useRef(false);
  useEffect(() => {
    if (demoCheckedRef.current) return;
    demoCheckedRef.current = true;
    if (isDemoMode(window.location.search)) {
      useGameStore.getState().enterDemoMode();
    }
  }, []);

  // Synchronously unlock WebAudio on the very first touch/click so iPhone Safari & Android Chrome play F1 engine audio reliably
  useEffect(() => {
    const unlockAudio = () => {
      audio.unlockForMobile();
    };
    window.addEventListener('touchstart', unlockAudio, { passive: true, once: true });
    window.addEventListener('pointerdown', unlockAudio, { passive: true, once: true });
    return () => {
      window.removeEventListener('touchstart', unlockAudio);
      window.removeEventListener('pointerdown', unlockAudio);
    };
  }, []);

  const handleRestart = () => {
    restartGame();
  };

  const handleGoToCarSelection = () => {
    setPhase('car_selection');
  };

  // Menu & car setup run inside a fixed-height shell: the phase content
  // owns an internal touch scroller instead of relying on document scroll
  // (unreliable in embedded mobile webviews — the "can't scroll to Modo de
  // Juego" bug of 2026-12-27). Drawing/racing/results keep document flow.
  const inShell = phase === 'menu' || phase === 'car_selection';

  return (
    <div
      className={`${inShell ? 'h-dvh overflow-hidden' : 'min-h-dvh'} bg-slate-950 text-slate-100 pt-safe pb-safe px-2 sm:py-3 sm:px-5 md:py-4 md:px-6 flex flex-col items-center justify-start gap-2 sm:gap-3 font-sans`}
    >
      <div
        className={`w-full max-w-5xl flex flex-col gap-2 sm:gap-3 ${inShell ? 'flex-1 min-h-0' : ''}`}
      >
        <GameUI
          phase={phase}
          tracks={TRACKS}
          selectedTrack={selectedTrack}
          players={players}
          carStats={CAR_STATS}
          activePlayerIndex={activePlayerIndex}
          gameMode={gameMode}
          onSelectTrack={setSelectedTrack}
          onSetGameMode={setGameMode}
          onSetupPlayers={setupPlayers}
          onStartDrawing={() => setPhase('drawing')}
          onStartRace={() => setPhase('racing')}
          raceResults={raceResults}
          onRestart={phase === 'menu' ? handleGoToCarSelection : handleRestart}
        />

        {(phase === 'drawing' || phase === 'racing') && (
          <Suspense
            fallback={
              <div
                className="w-full flex flex-col items-center justify-center gap-3 rounded-xl border border-slate-800 bg-slate-950 py-16"
                aria-live="polite"
              >
                <div className="text-[10px] sm:text-xs font-mono font-bold tracking-[0.3em] text-cyan-400 uppercase">
                  Draw Race
                </div>
                <div className="text-white font-extrabold text-base sm:text-xl text-center px-4">
                  {selectedTrack.name}
                </div>
                <div className="text-slate-400 text-xs sm:text-sm">
                  Cargando el circuito…
                </div>
                {/* Barra indeterminada: continuidad visual con la puerta de
                    carga de GameCanvas (mismo gradiente y grosor) mientras
                    el chunk 3D llega; si el prefetch ya lo descargó, este
                    fallback apenas se ve. */}
                <div className="w-48 sm:w-64 h-1.5 bg-slate-800 rounded-full overflow-hidden">
                  <div className="h-full w-1/3 bg-gradient-to-r from-cyan-400 to-emerald-400 rounded-full animate-load-slide" />
                </div>
              </div>
            }
          >
            <GameCanvas
              track={selectedTrack}
              players={players}
              carStats={CAR_STATS}
              activePlayerIndex={activePlayerIndex}
              phase={phase === 'drawing' ? 'drawing' : 'racing'}
              onPathDrawn={setDrawnPath}
              onStartRace={() => setPhase('racing')}
              onRaceFinished={(results) => {
                setRaceResults(results);
                setPhase('results');
              }}
              onRestart={handleRestart}
            />
          </Suspense>
        )}

        {/* Footer credits removed from the menu shell: every pixel of the
            fixed-height menu belongs to the wizard (the credits line pushed
            step content out of the first viewport on small phones). */}
      </div>

      <OfflineIndicator />
    </div>
  );
}
