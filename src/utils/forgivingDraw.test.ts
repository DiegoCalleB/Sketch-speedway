import { describe, it, expect } from 'vitest';
import type { Point, Track } from '../types';
import {
  validateStroke,
  scanCheckpoints,
  undoLastSegment,
  strokeFailureMessage,
  strokeSegmentCrossesGate,
  finishApproachVector,
  finishCrossingCos,
  MIN_STROKE_POINTS,
  FINISH_DIRECTION_LOOKBACK,
  GATE_CROSS_TOLERANCE
} from './forgivingDraw';
import {
  TRACKS,
  clampDrawnPointToTrackCorridor,
  getTrackSurfaceInfo,
  segToSegDistance
} from './tracks';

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

describe('segToSegDistance — distancia exacta entre segmentos', () => {
  const P = (x: number, y: number) => ({ x, y });

  it('es 0 si los segmentos se cruzan', () => {
    expect(segToSegDistance(P(0, 0), P(100, 100), P(0, 100), P(100, 0))).toBe(0);
  });

  it('mide la distancia entre paralelos', () => {
    expect(segToSegDistance(P(0, 0), P(100, 0), P(0, 30), P(100, 30))).toBeCloseTo(30);
  });

  it('mide la distancia al extremo más cercano', () => {
    // Segmento horizontal que termina 15 uds antes de la prolongación del otro
    expect(segToSegDistance(P(0, 0), P(85, 0), P(100, -50), P(100, 50))).toBeCloseTo(15);
  });
});

describe('strokeSegmentCrossesGate — tolerancia de proximidad a la puerta', () => {
  const P = (x: number, y: number): Point => ({ x, y, t: 0, speed: 4 });
  const g = gate(200); // puerta vertical x=200, y 150–250

  it('cruce exacto: true', () => {
    expect(strokeSegmentCrossesGate(P(150, 200), P(250, 200), g)).toBe(true);
  });

  it('roza la punta de la puerta a 15 uds (efecto cuerda): true', () => {
    // El tramo pasa 15 uds por debajo del extremo inferior de la puerta
    expect(strokeSegmentCrossesGate(P(150, 265), P(250, 265), g)).toBe(true);
  });

  it('pasa a 35 uds de la puerta (salto real): false', () => {
    expect(strokeSegmentCrossesGate(P(150, 285), P(250, 285), g)).toBe(false);
  });

  it('la tolerancia es la constante documentada', () => {
    expect(GATE_CROSS_TOLERANCE).toBe(20);
  });
});

// --- Integración con el circuito real y el pipeline real de dibujo ---
// Réplica del pipeline de GameCanvas: clamp al corredor con hint
// progresivo y regla de espaciado mínimo de 3,5 uds entre puntos.
const oval = TRACKS.find((tr) => tr.id === 'oval')!;

function drawThroughGame(pointer: { x: number; y: number }[]): Point[] {
  let segIdx = getTrackSurfaceInfo(pointer[0], oval).segmentIdx;
  const first = clampDrawnPointToTrackCorridor(pointer[0], oval, segIdx);
  segIdx = first.segmentIdx;
  const out: Point[] = [{ ...first.pt, t: 0, speed: 4 }];
  let t = 0;
  for (let i = 1; i < pointer.length; i++) {
    const c = clampDrawnPointToTrackCorridor(pointer[i], oval, segIdx);
    segIdx = c.segmentIdx;
    const last = out[out.length - 1];
    if (Math.hypot(c.pt.x - last.x, c.pt.y - last.y) < 3.5) continue;
    t += 16;
    out.push({ ...c.pt, t, speed: 4 });
  }
  return out;
}

function ptAt(deg: number, where: 'center' | 'inner') {
  const th = (deg * Math.PI) / 180;
  const r = where === 'center' ? [277.5, 144] : [215, 96];
  return { x: 400 + r[0] * Math.cos(th), y: 250 + r[1] * Math.sin(th) };
}

function dragsThrough(waypoints: { x: number; y: number }[], sampleEvery = 7) {
  const pts: { x: number; y: number }[] = [];
  for (let i = 1; i < waypoints.length; i++) {
    const a = waypoints[i - 1];
    const b = waypoints[i];
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(2, Math.round(d / sampleEvery));
    for (let j = i === 1 ? 0 : 1; j <= n; j++) {
      pts.push({ x: a.x + ((b.x - a.x) * j) / n, y: a.y + ((b.y - a.y) * j) / n });
    }
  }
  return pts;
}

describe('Óvalo — trazo manuscrito que valida sectores (regresión 2026-12-28)', () => {
  it('polígono tosco de 6 vértices pegado al interior: valida la vuelta entera', () => {
    // Antes del arreglo: missing_checkpoints — la cuerda del polígono pasaba
    // a 12,2 uds de la punta de S1 sin intersectarla ni acercar un vértice.
    const drawn = drawThroughGame(
      dragsThrough([90, 30, -30, -90, -150, -210, -270].map((a) => ptAt(a, 'inner')))
    );
    expect(scanCheckpoints(drawn, oval).crossed).toBe(3);
    expect(validateStroke(drawn, oval).kind).toBe('valid');
  });

  it('el atajo por el infield sigue fallando (no es un coladero)', () => {
    const raw = [
      { x: 385, y: 382 }, { x: 420, y: 330 }, { x: 430, y: 260 }, { x: 425, y: 180 },
      { x: 430, y: 120 }, { x: 500, y: 90 }, { x: 620, y: 130 }, { x: 690, y: 220 },
      { x: 660, y: 330 }, { x: 560, y: 390 }, { x: 450, y: 400 }, { x: 390, y: 392 }
    ].map((p, i) => ({ ...p, t: i * 16, speed: 4 }));
    const v = validateStroke(raw, oval);
    expect(v.kind).toBe('missing_checkpoints');
  });

  it('una cuerda que pasa 45 uds por dentro de la punta de S1 NO la valida', () => {
    // Polilínea sintética (sin clamp): rodea el óvalo pero su lado derecho
    // es la cuerda x=556, a 45 uds del extremo interior de S1 (x=601).
    const pts: Point[] = [];
    let tt = 0;
    const push = (x: number, y: number) => pts.push({ x, y, t: (tt += 16), speed: 4 });
    const line = (a: number[], b: number[], n: number) => {
      for (let i = 0; i <= n; i++) push(a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n);
    };
    line([400, 394], [556, 330], 8);
    line([556, 330], [556, 170], 10);
    line([556, 170], [400, 106], 8);
    line([400, 106], [122, 106], 10);
    line([122, 106], [122, 394], 10);
    line([122, 394], [400, 394], 10);
    expect(scanCheckpoints(pts, oval).crossed).toBe(0);
    const v = validateStroke(pts, oval);
    expect(v.kind).toBe('missing_checkpoints');
    if (v.kind === 'missing_checkpoints') expect(v.nextCheckpointIndex).toBe(0);
  });
});
