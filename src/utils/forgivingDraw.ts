import type { Point, Track, TrackPoint } from '../types';
import { checkSegmentCrossing, distToSegment, segToSegDistance } from './tracks';

/**
 * Dibujo indulgente (Fase 3 del plan b):
 * lógica pura de la validación del trazo al soltar el dedo y del
 * «DESHACER TRAMO». Antes, cualquier error al soltar (trazo corto,
 * sectores fuera de orden, meta al revés) borraba el trazo entero;
 * ahora la validación solo CLASIFICA el fallo y GameCanvas conserva
 * el trazo en pantalla para que el jugador lo corrija.
 */

export const MIN_STROKE_POINTS = 12;
/** Indulgencia ya existente: a esta distancia de la meta (o menos) el trazo se autocompleta. */
export const FINISH_AUTOCOMPLETE_DISTANCE = 65;
/**
 * Ventana de aproximación (unidades de recorrido) con la que se juzga el
 * SENTIDO del cruce de meta. Antes se usaba solo el último micro-segmento
 * (sin normalizar): con trazos segmentados o retomados (ratón a tirones,
 * dedo que corrige junto a la meta) ese segmento puede apuntar hacia atrás
 * por puro jitter aunque la aproximación sea correcta, y la vuelta se
 * rechazaba como «sentido contrario». Con la ventana, la dirección es la
 * del tramo de llegada completo: un cruce realmente al revés sigue dando
 * coseno ≈ −1 y se sigue rechazando.
 */
export const FINISH_DIRECTION_LOOKBACK = 40;
/** Coseno mínimo de la dirección de llegada: por debajo, el cruce es al revés. */
export const FINISH_DIRECTION_MIN_COS = -0.2;
/**
 * Tolerancia de proximidad segmento-puerta (unidades del mundo): un tramo
 * del trazo «cruza» una puerta si la roza a esta distancia o menos, aunque
 * no la intersecte exactamente. Motivo medido (2026-12-28): los puntos del
 * trazo van pinzados al corredor, pero el SEGMENTO entre dos puntos corta
 * la curva por dentro (efecto cuerda); un polígono manuscrito plausible
 * pegado al interior del Óvalo pasaba a 11,4–12,2 uds de la punta de S1
 * sin validarla, y un recorte fuerte con pinzado, a 15,7. La puerta solo
 * sobresale 14 uds del borde de pista (≈6,3 px en un móvil de 360 px):
 * menos de lo que un dedo puede garantizar dibujando rápido. 20 uds
 * (≈9 px a 360 px) cubre el efecto cuerda con margen y sigue muy por
 * debajo de un salto de puerta real (el atajo por el infield pasa a
 * 25,9 uds de S2 y a 228 de S3, y sigue fallando).
 */
export const GATE_CROSS_TOLERANCE = 20;

/**
 * ¿Cruza el tramo p1→p2 la puerta dada? Vale la intersección exacta o
 * pasar a GATE_CROSS_TOLERANCE o menos de cualquier punto del segmento
 * de la puerta (esto subsume el antiguo «vértice a menos de 12 uds»).
 */
export function strokeSegmentCrossesGate(
  p1: TrackPoint,
  p2: TrackPoint,
  gate: { p1: TrackPoint; p2: TrackPoint }
): boolean {
  if (checkSegmentCrossing(p1, p2, gate)) return true;
  return segToSegDistance(p1, p2, gate.p1, gate.p2) <= GATE_CROSS_TOLERANCE;
}

/** Distancia mínima (unidades del circuito) que retira un DESHACER sin checkpoints. */
export const UNDO_STRETCH_MIN_DISTANCE = 90;
/** Un DESHACER sin checkpoints nunca retira más de esta fracción del trazo. */
export const UNDO_STRETCH_MAX_FRACTION = 0.5;

export type StrokeValidation =
  | {
      kind: 'valid';
      /** Puntos efectivos de la vuelta (incluye el punto de autocompletado si se añadió). */
      points: Point[];
      finishCrossIdx: number;
      checkpointsCrossed: number;
    }
  | { kind: 'too_short'; points: Point[]; checkpointsCrossed: number }
  | {
      kind: 'missing_checkpoints';
      points: Point[];
      checkpointsCrossed: number;
      requiredCheckpoints: number;
      /** Índice del primer checkpoint NO cruzado: es el tramo problemático a resaltar. */
      nextCheckpointIndex: number;
    }
  | { kind: 'no_finish'; points: Point[]; checkpointsCrossed: number }
  | {
      kind: 'reverse_finish';
      points: Point[];
      checkpointsCrossed: number;
      finishCrossIdx: number;
    };

export type StrokeFailureKind = Exclude<StrokeValidation['kind'], 'valid'>;

/** Recorre el trazo contando checkpoints cruzados EN ORDEN (misma regla que el guardado en vivo). */
export function scanCheckpoints(
  points: Point[],
  track: Track
): { crossed: number; lastCrossIdx: number } {
  let crossed = 0;
  let lastCrossIdx = 0;
  for (let i = 1; i < points.length; i++) {
    const p1 = points[i - 1];
    const p2 = points[i];
    while (crossed < track.checkpoints.length) {
      const cp = track.checkpoints[crossed];
      if (strokeSegmentCrossesGate(p1, p2, cp)) {
        crossed++;
        lastCrossIdx = i;
      } else {
        break;
      }
    }
  }
  return { crossed, lastCrossIdx };
}

/**
 * Vector de aproximación a un punto del trazo: desde el punto situado
 * ~`lookbackDistance` unidades de recorrido ANTES de `endIdx` hasta ese
 * punto. Si el recorrido disponible es más corto, usa todo lo que haya;
 * si el último tramo es degenerado, cae al último segmento disponible.
 * Es la dirección «real» de llegada, inmune al jitter del segmento final.
 */
export function finishApproachVector(
  points: Point[],
  endIdx: number,
  lookbackDistance: number = FINISH_DIRECTION_LOOKBACK
): { x: number; y: number } {
  const end = points[endIdx];
  if (!end || endIdx <= 0) return { x: 0, y: 0 };
  let acc = 0;
  let startIdx = 0;
  for (let i = endIdx; i >= 1; i--) {
    acc += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    if (acc >= lookbackDistance) {
      startIdx = i - 1;
      break;
    }
  }
  const start = points[startIdx];
  const vec = { x: end.x - start.x, y: end.y - start.y };
  if (Math.hypot(vec.x, vec.y) > 0.001) return vec;
  // Recorrido degenerado (puntos repetidos): último segmento no nulo.
  for (let i = endIdx; i >= 1; i--) {
    const seg = { x: points[i].x - points[i - 1].x, y: points[i].y - points[i - 1].y };
    if (Math.hypot(seg.x, seg.y) > 0.001) return seg;
  }
  return { x: 0, y: 0 };
}

/**
 * Coseno entre la dirección de aproximación (ventana de
 * FINISH_DIRECTION_LOOKBACK) y la dirección oficial de la parrilla.
 * ≈ 1 llegando bien; ≈ −1 cruzando al revés. Sin evidencia (vector nulo)
 * devuelve 1: no se castiga lo que no se puede juzgar.
 */
export function finishCrossingCos(
  points: Point[],
  crossIdx: number,
  gridAngle: number
): number {
  const vec = finishApproachVector(points, crossIdx);
  const len = Math.hypot(vec.x, vec.y);
  if (len <= 0.001) return 1;
  return (vec.x * Math.cos(gridAngle) + vec.y * Math.sin(gridAngle)) / len;
}

/**
 * Valida el trazo al soltar, replicando exactamente las reglas históricas
 * (incluidas las indulgencias: autocompletado a ≤65 de meta) pero SIN
 * efectos secundarios: devuelve la clasificación y, si es válido, los
 * puntos efectivos y el índice de cruce de meta.
 */
export function validateStroke(rawPoints: Point[], track: Track): StrokeValidation {
  const points = [...rawPoints];
  const { crossed, lastCrossIdx } = scanCheckpoints(points, track);
  const requiredCheckpoints = track.checkpoints.length;

  if (points.length < MIN_STROKE_POINTS) {
    return { kind: 'too_short', points, checkpointsCrossed: crossed };
  }

  if (crossed < requiredCheckpoints) {
    return {
      kind: 'missing_checkpoints',
      points,
      checkpointsCrossed: crossed,
      requiredCheckpoints,
      nextCheckpointIndex: crossed
    };
  }

  let finishCrossIdx = -1;
  for (let i = Math.max(1, lastCrossIdx); i < points.length; i++) {
    if (checkSegmentCrossing(points[i - 1], points[i], track.startLine)) {
      finishCrossIdx = i;
      break;
    }
  }

  // Indulgencia histórica: si pasó todos los checkpoints y soltó cerca de
  // la meta, se añade el punto que cruza la línea y la vuelta vale.
  if (finishCrossIdx === -1) {
    const endPt = points[points.length - 1];
    const distToStartLine = distToSegment(endPt, track.startLine.p1, track.startLine.p2).dist;
    if (distToStartLine <= FINISH_AUTOCOMPLETE_DISTANCE) {
      const gridAngle = track.startGrid[0].angle;
      const midStartLine = {
        x: (track.startLine.p1.x + track.startLine.p2.x) * 0.5,
        y: (track.startLine.p1.y + track.startLine.p2.y) * 0.5
      };
      points.push({
        x: midStartLine.x + Math.cos(gridAngle) * 28,
        y: midStartLine.y + Math.sin(gridAngle) * 28,
        t: endPt.t + 25,
        speed: Math.max(3.5, endPt.speed)
      });
      finishCrossIdx = points.length - 1;
    }
  }

  if (finishCrossIdx === -1) {
    return { kind: 'no_finish', points, checkpointsCrossed: crossed };
  }

  // Sentido del cruce juzgado con la ventana de aproximación completa, no
  // con el último micro-segmento: un trazo segmentado/retomado puede cruzar
  // la línea con un segmento final tembloroso y aun así llegar bien; un
  // cruce realmente al revés mantiene el coseno ≈ −1 en toda la ventana.
  const gridAngle = track.startGrid[0].angle;
  if (finishCrossingCos(points, finishCrossIdx, gridAngle) < FINISH_DIRECTION_MIN_COS) {
    return { kind: 'reverse_finish', points, checkpointsCrossed: crossed, finishCrossIdx };
  }

  return { kind: 'valid', points, finishCrossIdx, checkpointsCrossed: crossed };
}

/** Mensaje específico para cada tipo de fallo (el trazo se conserva siempre). */
export function strokeFailureMessage(
  failure: StrokeFailureKind,
  detail: { lapNumber: number; checkpointsCrossed?: number; requiredCheckpoints?: number }
): string {
  switch (failure) {
    case 'too_short':
      return `La trazada de la Vuelta ${detail.lapNumber} es demasiado corta. Tu trazo se queda: sigue dibujando desde su final hasta cruzar la meta.`;
    case 'missing_checkpoints':
      return `Faltan sectores en V${detail.lapNumber} (${detail.checkpointsCrossed}/${detail.requiredCheckpoints}). Tu trazo se queda: pasa por la puerta S${(detail.checkpointsCrossed || 0) + 1} marcada en rojo y sigue hasta la meta.`;
    case 'no_finish':
      return `¡Casi! Cruza la línea blanca de META para cerrar la Vuelta ${detail.lapNumber}. Tu trazo se queda: sigue desde su final.`;
    case 'reverse_finish':
      return 'Estás cruzando la meta en sentido contrario. Tu trazo se queda: deshaz el último tramo y cruza la meta en el sentido de la flecha.';
  }
}

export interface SegmentSnapshot {
  sector: number;
  length: number;
}

export interface UndoSegmentResult {
  /** Nº de puntos que se conservan (recortar el trazo a esta longitud). */
  keepLength: number;
  snapshots: SegmentSnapshot[];
  sector: number;
  changed: boolean;
}

/**
 * DESHACER TRAMO indulgente. Nunca borra más que el último tramo:
 * - Con checkpoints fijados, conserva la semántica histórica de snapshots
 *   (volver a la foto del checkpoint anterior).
 * - Antes del primer checkpoint (o justo sobre él), en vez de volver a la
 *   foto inicial de 1 punto, retira solo el último tramo razonable por
 *   distancia: al menos UNDO_STRETCH_MIN_DISTANCE unidades, pero nunca
 *   más de la mitad del trazo, y siempre queda al menos el punto inicial.
 */
export function undoLastSegment(
  points: Point[],
  snapshots: SegmentSnapshot[]
): UndoSegmentResult {
  const unchanged: UndoSegmentResult = {
    keepLength: points.length,
    snapshots,
    sector: snapshots.length > 0 ? snapshots[snapshots.length - 1].sector : 0,
    changed: false
  };
  if (points.length <= 1) return unchanged;

  const lastSnap = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;

  // Hay trazo parcial más allá del último checkpoint fijado y al menos dos
  // fotos: semántica histórica (volver a la foto anterior a la última).
  if (snapshots.length >= 2) {
    const prev = snapshots[snapshots.length - 2];
    if (points.length > prev.length) {
      return {
        keepLength: Math.max(1, prev.length),
        snapshots: snapshots.slice(0, -1),
        sector: prev.sector,
        changed: true
      };
    }
    return unchanged;
  }

  // Un solo checkpoint fijado y trazo parcial tras él: volver a esa foto
  // (antes esto borraba TODO el trazo).
  if (lastSnap && points.length > lastSnap.length) {
    return {
      keepLength: Math.max(1, lastSnap.length),
      snapshots,
      sector: lastSnap.sector,
      changed: true
    };
  }

  // Sin checkpoints útiles (antes del primero, o justo sobre él): retirar
  // solo el último tramo por distancia.
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  const target = Math.min(
    Math.max(UNDO_STRETCH_MIN_DISTANCE, total * 0.25),
    total * UNDO_STRETCH_MAX_FRACTION
  );
  let acc = 0;
  let keepLength = 1;
  for (let i = points.length - 1; i >= 1; i--) {
    acc += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    if (acc >= target) {
      keepLength = i;
      break;
    }
  }
  keepLength = Math.max(1, Math.min(keepLength, points.length - 1));
  return {
    keepLength,
    snapshots: [],
    sector: 0,
    changed: keepLength < points.length
  };
}
