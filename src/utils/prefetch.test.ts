import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  scheduleChunkPrefetch,
  __resetPrefetchState,
  type Scheduler
} from './prefetch';

// Scheduler manual: captura el callback para dispararlo cuando el test quiera.
function manualScheduler() {
  let cb: (() => void) | null = null;
  const scheduler: Scheduler = (fn) => {
    cb = fn;
  };
  return {
    scheduler,
    fire: () => {
      const fn = cb;
      cb = null;
      fn?.();
    },
    get pending() {
      return cb !== null;
    }
  };
}

describe('scheduleChunkPrefetch', () => {
  beforeEach(() => {
    __resetPrefetchState();
  });

  it('programa una sola vez aunque se llame varias veces', () => {
    const m = manualScheduler();
    const importer = vi.fn(() => Promise.resolve({}));
    expect(scheduleChunkPrefetch(importer, m.scheduler)).toBe(true);
    expect(scheduleChunkPrefetch(importer, m.scheduler)).toBe(false);
    expect(scheduleChunkPrefetch(importer, m.scheduler)).toBe(false);
    expect(m.pending).toBe(true);
    expect(importer).not.toHaveBeenCalled();
  });

  it('no descarga nada hasta que el scheduler dispara (tiempo ocioso)', () => {
    const { scheduler, fire } = manualScheduler();
    const importer = vi.fn(() => Promise.resolve({}));
    scheduleChunkPrefetch(importer, scheduler);
    expect(importer).not.toHaveBeenCalled();
    fire();
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it('un segundo disparo del scheduler no repite la descarga', () => {
    let cb: (() => void) | null = null;
    const scheduler: Scheduler = (fn) => {
      cb = fn;
    };
    const importer = vi.fn(() => Promise.resolve({}));
    scheduleChunkPrefetch(importer, scheduler);
    cb?.();
    cb?.();
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it('traga un fallo de red del prefetch sin lanzar ni dejar rechazo flotante', async () => {
    const { scheduler, fire } = manualScheduler();
    const importer = vi.fn(() => Promise.reject(new Error('red caída')));
    scheduleChunkPrefetch(importer, scheduler);
    fire();
    // Deja correr las microtareas: el catch interno debe absorber el rechazo.
    await Promise.resolve();
    await Promise.resolve();
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it('tras un fallo, un nuevo ciclo (reset) puede volver a programar', async () => {
    const { scheduler, fire } = manualScheduler();
    const importer = vi.fn(() => Promise.reject(new Error('red caída')));
    scheduleChunkPrefetch(importer, scheduler);
    fire();
    await Promise.resolve();
    __resetPrefetchState();
    const ok = vi.fn(() => Promise.resolve({}));
    expect(scheduleChunkPrefetch(ok, scheduler)).toBe(true);
    fire();
    expect(ok).toHaveBeenCalledTimes(1);
  });
});
