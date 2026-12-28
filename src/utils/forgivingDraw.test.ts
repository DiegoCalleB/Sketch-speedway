import { describe, it, expect } from 'vitest';
import type { Point, Track } from '../types';
import {
  validateStroke,
  scanCheckpoints,
  undoLastSegment,
  strokeFailureMessage,
  finishApproachVector,
  finishCrossingCos,
  MIN_STROKE_POINTS,
  FINISH_DIRECTION_LOOKBACK
} from './forgivingDraw';

// Circuito sintético mínimo: recta de izquierda a derecha (ángulo de meta = 0),
// 3 checkpoints verticales en x=200/400/550 y meta vertical en x=700 (y 150–250).
const gate = (x: number, y1 = 150, y2 = 250) => ({
  p1: { x, y: y1 },
  p2: { x, y: y2 }
});

const makeTrack = (checkpoints = [gate(200), gate(400), gate(550)]): Track =>
  ({
    width: 800,
    height: 500,
    startGrid: [{ x: 60, y: 200, angle: 0 }],
    startLine: gate(700),
    checkpoints
  }) as unknown as Track;

let t = 0;
const pt = (x: number, y = 200): Point => ({ x, y, t: (t += 16), speed: 5 });
const line = (from: number, to: number, step = 20, y = 200): Point[] => {
  const pts: Point[] = [];
  for (let x = from; x <= to; x += step) pts.push(pt(x, y));
  return pts;
};

describe('validateStroke — clasificación del fallo al soltar', () => {
  it('trazo completo y en orden: válido, con cruce de meta localizado', () => {
    const pts = line(60, 720);
    const res = validateStroke(pts, makeTrack());
    expect(res.kind).toBe('valid');
    if (res.kind === 'valid') {
      expect(res.checkpointsCrossed).toBe(3);
      expect(res.points[res.finishCrossIdx].x).toBeGreaterThanOrEqual(700);
      expect(res.points.length).toBe(pts.length);
    }
  });

  it('trazo demasiado corto: too_short y el trazo se conserva entero', () => {
    const pts = line(60, 140, 20).slice(0, MIN_STROKE_POINTS - 1);
    const res = validateStroke(pts, makeTrack());
    expect(res.kind).toBe('too_short');
    expect(res.points.length).toBe(pts.length);
    expect(res.points).toEqual(pts);
  });

  it('faltan checkpoints: missing_checkpoints con el sector problemático identificado', () => {
    const pts = line(60, 300); // cruza S1 (x=200) pero no S2 ni S3
    const res = validateStroke(pts, makeTrack());
    expect(res.kind).toBe('missing_checkpoints');
    if (res.kind === 'missing_checkpoints') {
      expect(res.checkpointsCrossed).toBe(1);
      expect(res.requiredCheckpoints).toBe(3);
      expect(res.nextCheckpointIndex).toBe(1);
    }
    expect(res.points.length).toBe(pts.length);
  });

  it('checkpoint saltado (fuera de orden): el escaneo en orden no lo da por cruzado', () => {
    // S1 está fuera de la línea de trazada (y 300–380); el trazo pasa S2 y S3
    // pero sin S1 el progreso en orden es 0: es el caso «fuera de orden».
    const track = makeTrack([gate(200, 300, 380), gate(400), gate(550)]);
    const pts = line(60, 720);
    const res = validateStroke(pts, track);
    expect(res.kind).toBe('missing_checkpoints');
    if (res.kind === 'missing_checkpoints') {
      expect(res.checkpointsCrossed).toBe(0);
      expect(res.nextCheckpointIndex).toBe(0);
    }
    expect(res.points.length).toBe(pts.length);
  });

  it('todos los sectores pero sin cruzar meta ni estar cerca: no_finish, trazo conservado', () => {
    const pts = line(60, 600); // termina a 100 unidades de la meta (> 65)
    const res = validateStroke(pts, makeTrack());
    expect(res.kind).toBe('no_finish');
    expect(res.points.length).toBe(pts.length);
  });

  it('indulgencia histórica: soltando a ≤65 de meta se autocompleta y la vuelta es válida', () => {
    const pts = line(60, 660); // termina a 40 unidades de la meta
    const res = validateStroke(pts, makeTrack());
    expect(res.kind).toBe('valid');
    if (res.kind === 'valid') {
      expect(res.points.length).toBe(pts.length + 1); // punto de autocompletado añadido
      expect(res.finishCrossIdx).toBe(res.points.length - 1);
    }
  });

  it('meta cruzada en sentido contrario: reverse_finish, trazo conservado', () => {
    const pts = [
      ...line(60, 560), // cruza S1, S2 y S3 en orden
      pt(560, 100),
      pt(720, 100), // rodea la meta por fuera de la puerta
      pt(720, 200),
      pt(680, 200) // cruza la meta de derecha a izquierda: al revés
    ];
    const res = validateStroke(pts, makeTrack());
    expect(res.kind).toBe('reverse_finish');
    expect(res.points.length).toBe(pts.length);
  });

  it('scanCheckpoints cuenta en orden y anota el índice del último cruce', () => {
    const { crossed, lastCrossIdx } = scanCheckpoints(line(60, 460), makeTrack());
    expect(crossed).toBe(2);
    expect(lastCrossIdx).toBeGreaterThan(0);
  });

  it('soltar junto al extremo de la meta (autocompletado) no es «sentido contrario» aunque el punto sintético retroceda en x', () => {
    // El trazo rodea la meta por encima de su extremo (y<150 al pasar x=700,
    // sin cruzar el segmento) y suelta a ~45 unidades del extremo: entra el
    // autocompletado histórico (≤65). El punto sintético cae en x=728 desde
    // x=735: con el chequeo antiguo (último segmento, sin normalizar) el
    // dot era −7 < −0.2 y la vuelta se rechazaba como reverse_finish.
    const pts = [
      ...line(60, 660), // cruza S1, S2 y S3 en orden
      pt(690, 120),
      pt(712, 110),
      pt(735, 122)
    ];
    const res = validateStroke(pts, makeTrack());
    expect(res.kind).toBe('valid');
    if (res.kind === 'valid') {
      expect(res.points.length).toBe(pts.length + 1); // punto de autocompletado
      expect(res.checkpointsCrossed).toBe(3);
    }
  });
});

describe('finishApproachVector / finishCrossingCos — sentido del cruce con ventana de aproximación', () => {
  it('el vector de aproximación cubre la ventana de recorrido, no el último segmento', () => {
    const pts = line(0, 200, 10);
    const vec = finishApproachVector(pts, pts.length - 1, FINISH_DIRECTION_LOOKBACK);
    expect(vec.x).toBeCloseTo(FINISH_DIRECTION_LOOKBACK);
    expect(vec.y).toBeCloseTo(0);
  });

  it('si el recorrido disponible es más corto que la ventana, usa todo el trazo', () => {
    const pts = line(100, 120, 10); // 3 puntos, 20 unidades en total
    const vec = finishApproachVector(pts, pts.length - 1, FINISH_DIRECTION_LOOKBACK);
    expect(vec.x).toBeCloseTo(20);
    expect(vec.y).toBeCloseTo(0);
  });

  it('un último micro-segmento tembloroso hacia atrás (trazo segmentado) no convierte la llegada en «al revés»', () => {
    // Aproximación limpia hacia +x y, junto a la meta, un segmento final
    // corto que retrocede en x (jitter típico de ratón a tirones): con el
    // chequeo antiguo el dot de ese segmento era −8 < −0.2 → reverse_finish.
    const pts = [...line(60, 680), pt(712, 200), pt(704, 214)];
    expect(finishCrossingCos(pts, pts.length - 1, 0)).toBeGreaterThan(0.5);
  });

  it('una llegada realmente al revés mantiene el coseno ≈ −1 en toda la ventana', () => {
    const pts = Array.from({ length: 20 }, (_, i) => pt(720 - i * 20, 200));
    expect(finishCrossingCos(pts, pts.length - 1, 0)).toBeLessThan(-0.9);
  });

  it('sin evidencia (puntos repetidos) no se castiga: coseno 1', () => {
    const pts = Array.from({ length: 6 }, () => pt(300, 200));
    expect(finishCrossingCos(pts, pts.length - 1, 0)).toBe(1);
    expect(finishApproachVector(pts, pts.length - 1)).toEqual({ x: 0, y: 0 });
  });

  it('trazo segmentado que cierra la vuelta con zigzag junto a la meta: válido', () => {
    // Llegada correcta con un zigzag final: el segmento que cruza la meta
    // es diagonal y corto, pero la aproximación completa va hacia +x.
    const pts = [
      ...line(60, 640),
      pt(668, 214),
      pt(684, 188),
      pt(716, 206) // cruza la meta (x=700) en diagonal
    ];
    const res = validateStroke(pts, makeTrack());
    expect(res.kind).toBe('valid');
  });
});

describe('strokeFailureMessage — aviso específico por tipo de fallo', () => {
  it('missing_checkpoints nombra la puerta que falta', () => {
    const msg = strokeFailureMessage('missing_checkpoints', {
      lapNumber: 1,
      checkpointsCrossed: 1,
      requiredCheckpoints: 3
    });
    expect(msg).toContain('1/3');
    expect(msg).toContain('S2');
    expect(msg).toContain('se queda');
  });

  it('reverse_finish indica el sentido contrario y que el trazo se conserva', () => {
    const msg = strokeFailureMessage('reverse_finish', { lapNumber: 2 });
    expect(msg).toContain('sentido contrario');
    expect(msg).toContain('se queda');
  });
});

describe('undoLastSegment — DESHACER TRAMO indulgente', () => {
  const straight = (n: number, spacing = 10): Point[] =>
    Array.from({ length: n }, (_, i) => ({ x: i * spacing, y: 0, t: i * 16, speed: 5 }));

  it('con ≥2 checkpoints fijados mantiene la semántica histórica de snapshots', () => {
    const res = undoLastSegment(straight(100), [
      { sector: 1, length: 40 },
      { sector: 2, length: 70 }
    ]);
    expect(res.changed).toBe(true);
    expect(res.keepLength).toBe(40);
    expect(res.sector).toBe(1);
    expect(res.snapshots).toEqual([{ sector: 1, length: 40 }]);
  });

  it('con 1 checkpoint y trazo parcial tras él, vuelve a la foto del checkpoint (antes borraba todo)', () => {
    const res = undoLastSegment(straight(80), [{ sector: 1, length: 50 }]);
    expect(res.keepLength).toBe(50);
    expect(res.sector).toBe(1);
    expect(res.snapshots).toEqual([{ sector: 1, length: 50 }]);
  });

  it('antes del primer checkpoint retira solo el último tramo por distancia, no todo', () => {
    const pts = straight(100); // 990 unidades, sin checkpoints
    const res = undoLastSegment(pts, []);
    expect(res.changed).toBe(true);
    expect(res.sector).toBe(0);
    // Objetivo: ~25 % del recorrido (247,5 u), con tope del 50 %.
    expect(res.keepLength).toBe(75);
    expect(res.keepLength).toBeGreaterThan(pts.length / 2);
  });

  it('antes del primer checkpoint con trazo corto retira como mucho la mitad', () => {
    const pts = straight(10); // 90 unidades
    const res = undoLastSegment(pts, []);
    expect(res.keepLength).toBe(5);
    expect(res.keepLength).toBeGreaterThan(1);
  });

  it('justo sobre el primer checkpoint, deshacer baja del checkpoint recortando por distancia', () => {
    const pts = straight(50);
    const res = undoLastSegment(pts, [{ sector: 1, length: 50 }]);
    expect(res.sector).toBe(0);
    expect(res.snapshots).toEqual([]);
    expect(res.keepLength).toBeGreaterThan(1);
    expect(res.keepLength).toBeLessThan(50);
  });

  it('con un solo punto no cambia nada', () => {
    const res = undoLastSegment(straight(1), []);
    expect(res.changed).toBe(false);
    expect(res.keepLength).toBe(1);
  });

  it('nunca deja el trazo en cero: siempre queda al menos el punto inicial', () => {
    const res = undoLastSegment(straight(3, 200), []);
    expect(res.keepLength).toBeGreaterThanOrEqual(1);
    expect(res.keepLength).toBeLessThan(3);
  });
});
