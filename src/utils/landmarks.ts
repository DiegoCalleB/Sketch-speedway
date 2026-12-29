// Circuit identity landmarks (Puerto B del plan §36.5).
//
// Until now every circuit shared the same scenery system (instanced trees,
// grandstands, skyline, the marina to the south): circuits were told apart
// only by their layout. Each track now gets ONE cheap landmark at a
// hand-verified infield anchor — a few merged primitives, saturated accent
// colours so it also reads from the top-down drawing view (a grey/beige
// landmark would vanish in the cenital view; that was the v2 preview's
// Monaco problem). Anchors were computed by scanning each track's infield
// for the point with maximum clearance to the inner boundary (grid search
// over the real track data, §39): clearances to the inner boundary are
// 91–100 world units and to the outer boundary ≥ 171 (forest: its pocket
// sits 15 units from the far arm's outer edge, like the trees there).
// Landmark footprints stay within a 26-unit radius of the anchor, so no
// landmark can ever touch the racing surface.

export type LandmarkKind =
  | 'speedway-tower' // Óvalo: torre-discoteca de speedway americano
  | 'jarama-tower' // Jarama: su torre de control acampanada
  | 'forest-bridge' // Forestal: puente peatonal de madera
  | 'madring-arch' // Madring: arco IFEMA + torres
  | 'monaco-casino' // Mónaco: bloque de casino con cúpula dorada
  | 'monza-gate'; // Monza (Grand Prix): puerta-templo del parque

export interface TrackLandmark {
  kind: LandmarkKind;
  /** Anchor in track coordinates (x right, y down, world 800×500). */
  x: number;
  y: number;
  /** Max horizontal footprint radius from the anchor, world units. */
  footprintRadius: number;
}

export const TRACK_LANDMARKS: Record<string, TrackLandmark> = {
  oval: { kind: 'speedway-tower', x: 400, y: 249, footprintRadius: 16 },
  jarama: { kind: 'jarama-tower', x: 247, y: 249, footprintRadius: 16 },
  forest: { kind: 'forest-bridge', x: 582, y: 130, footprintRadius: 26 },
  madring: { kind: 'madring-arch', x: 538, y: 253, footprintRadius: 24 },
  monaco: { kind: 'monaco-casino', x: 305, y: 260, footprintRadius: 22 },
  grandprix: { kind: 'monza-gate', x: 306, y: 254, footprintRadius: 20 }
};

export function landmarkForTrack(trackId: string): TrackLandmark | null {
  return TRACK_LANDMARKS[trackId] ?? null;
}
