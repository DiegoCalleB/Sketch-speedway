// Prefetch programado del chunk 3D (GameCanvas + three.js, ~312 KB gzip).
//
// Por qué: el chunk solo se descargaba cuando el jugador tocaba «¡JUGAR YA!»,
// así que la espera de red + parseo caía entera DESPUÉS del toque (medido:
// el recurso empezaba a bajar en el instante del toque y la vista de dibujo
// llegaba 0,8–3,0 s después). El menú, en cambio, se lee durante varios
// segundos: programar la descarga en tiempo ocioso tras montar el menú la
// saca del camino crítico sin montar el componente ni cambiar ningún
// comportamiento — React.lazy resuelve después desde la caché de módulos.
//
// Garantías:
// - Una sola vez por sesión de página (guard interno), aunque se llame en
//   cada render o cambio de fase.
// - Nunca lanza: un fallo de red en el prefetch se traga en silencio; el
//   import real de React.lazy reintentará al entrar a dibujar.
// - Usa requestIdleCallback cuando existe (con timeout para garantizar el
//   disparo) y setTimeout como fallback (Safari).

export type Importer = () => Promise<unknown>;
export type Scheduler = (cb: () => void) => void;

interface IdleDeadlineLike {
  didTimeout: boolean;
  timeRemaining: () => number;
}

type RequestIdleCallbackLike = (
  cb: (deadline: IdleDeadlineLike) => void,
  opts?: { timeout?: number }
) => number;

const defaultScheduler: Scheduler = (cb) => {
  const ric = (globalThis as { requestIdleCallback?: RequestIdleCallbackLike })
    .requestIdleCallback;
  if (typeof ric === 'function') {
    ric(() => cb(), { timeout: 2000 });
  } else {
    setTimeout(cb, 800);
  }
};

let scheduled = false;
let loaded = false;

/**
 * Programa la descarga del chunk pesado en tiempo ocioso. Idempotente:
 * llamadas posteriores no hacen nada. Devuelve true solo la primera vez.
 */
export function scheduleChunkPrefetch(
  importer: Importer,
  scheduler: Scheduler = defaultScheduler
): boolean {
  if (scheduled) return false;
  scheduled = true;
  scheduler(() => {
    if (loaded) return;
    loaded = true;
    // El resultado no se usa: es solo calentar la caché de módulos/HTTP.
    // El catch evita unhandled rejections si la red falla en segundo plano.
    importer().catch(() => {
      // Permitir un reintento futuro vía el import real de React.lazy;
      // aquí no hay nada que recuperar ni que mostrar al jugador.
      loaded = false;
    });
  });
  return true;
}

/** Solo para tests: restablece el guard entre casos. */
export function __resetPrefetchState(): void {
  scheduled = false;
  loaded = false;
}
