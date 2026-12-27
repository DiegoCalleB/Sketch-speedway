import * as THREE from 'three';

/**
 * Fase 7 (plan b) — Instancing seguro del entorno.
 *
 * Lógica pura que convierte los elementos repetidos del entorno que antes se
 * montaban como mallas individuales (árboles de Environment3D, torres de
 * iluminación, montañas del horizonte y skyline) en instancias de
 * InstancedMesh. Cada matriz de instancia se compone de EXACTAMENTE los
 * mismos datos (posición, rotación, escala) que antes colocaban las mallas
 * individuales: paridad visual por construcción.
 *
 * Nada de aquí toca colisiones ni datos de física: es solo render.
 */

// ---------------------------------------------------------------------------
// Árboles
// ---------------------------------------------------------------------------

export interface EnvTreeInput {
  x: number;
  y: number;
  size: number;
  type: 'pine' | 'leaf';
}

export type TreeArchetype = 'palm' | 'pine' | 'oak';

/** Clasificación histórica del JSX: cada 3er árbol (idx % 3 === 0) es palmera,
 *  aunque su tipo diga 'pine'; el resto, pino si type==='pine' y roble si no. */
export const classifyTree = (tree: EnvTreeInput, idx: number): TreeArchetype =>
  idx % 3 === 0 ? 'palm' : tree.type === 'pine' ? 'pine' : 'oak';

/** Escala y rotación históricas por árbol (mismos cálculos que el JSX). */
export const treeScaleVar = (idx: number) => 0.88 + ((idx * 17) % 30) / 100;
export const treeRotZ = (idx: number) => ((idx * 53) % 360) * (Math.PI / 180);
export const treeSize = (tree: EnvTreeInput, idx: number) => tree.size * treeScaleVar(idx);

/** Balanceo por viento histórico (useFrame sobre el grupo de cada árbol). */
export const getTreeSway = (idx: number, elapsed: number) => ({
  x: Math.sin(elapsed * 1.8 + idx * 0.5) * 0.014,
  y: Math.cos(elapsed * 1.3 + idx * 0.3) * 0.012
});

export type TreePartKind =
  | 'shadowDisc'
  | 'trunkPalm'
  | 'trunk'
  | 'coconut'
  | 'frondAUpper'
  | 'frondALower'
  | 'frondBUpper'
  | 'frondBLower'
  | 'frondC'
  | 'pineCone1'
  | 'pineCone2'
  | 'pineCone3'
  | 'pineCone4'
  | 'oakLobe1'
  | 'oakLobe2'
  | 'oakLobe3'
  | 'oakLobe4'
  | 'oakLobe5'
  | 'oakLobe6';

export type EnvGeometryKind = 'circle' | 'cylinder' | 'sphere' | 'box' | 'cone' | 'dodecahedron';

export interface TreePartSpec {
  kind: TreePartKind;
  geometry: { type: EnvGeometryKind; args: number[] };
  /** Sin color → material básico (disco de sombra). */
  color?: string;
  roughness?: number;
  flatShading?: boolean;
  castShadow: boolean;
  receiveShadow: boolean;
}

/** Geometrías unitarias (tamaño con sz = 1): la escala real va en la matriz. */
export const TREE_PART_SPECS: Record<TreePartKind, TreePartSpec> = {
  shadowDisc: {
    kind: 'shadowDisc',
    geometry: { type: 'circle', args: [1, 12] },
    castShadow: false,
    receiveShadow: false
  },
  trunkPalm: {
    kind: 'trunkPalm',
    geometry: { type: 'cylinder', args: [0.042, 0.09, 0.8, 7] },
    color: '#634832',
    roughness: 0.94,
    castShadow: true,
    receiveShadow: true
  },
  trunk: {
    kind: 'trunk',
    geometry: { type: 'cylinder', args: [0.06, 0.11, 0.48, 7] },
    color: '#4a3322',
    roughness: 0.94,
    castShadow: true,
    receiveShadow: true
  },
  coconut: {
    kind: 'coconut',
    geometry: { type: 'sphere', args: [0.048, 6, 6] },
    color: '#5c3d1e',
    roughness: 0.86,
    castShadow: false,
    receiveShadow: false
  },
  frondAUpper: {
    kind: 'frondAUpper',
    geometry: { type: 'box', args: [0.38, 0.13, 0.12] },
    color: '#3d833a',
    roughness: 0.74,
    castShadow: true,
    receiveShadow: false
  },
  frondALower: {
    kind: 'frondALower',
    geometry: { type: 'box', args: [0.38, 0.13, 0.12] },
    color: '#2d682d',
    roughness: 0.74,
    castShadow: true,
    receiveShadow: false
  },
  frondBUpper: {
    kind: 'frondBUpper',
    geometry: { type: 'box', args: [0.28, 0.095, 0.09] },
    color: '#4a9442',
    roughness: 0.76,
    castShadow: true,
    receiveShadow: false
  },
  frondBLower: {
    kind: 'frondBLower',
    geometry: { type: 'box', args: [0.28, 0.095, 0.09] },
    color: '#357433',
    roughness: 0.76,
    castShadow: true,
    receiveShadow: false
  },
  frondC: {
    kind: 'frondC',
    geometry: { type: 'box', args: [0.18, 0.055, 0.07] },
    color: '#539e48',
    roughness: 0.78,
    castShadow: false,
    receiveShadow: false
  },
  pineCone1: {
    kind: 'pineCone1',
    geometry: { type: 'cone', args: [0.44, 0.62, 8] },
    color: '#1b3a22',
    roughness: 0.88,
    castShadow: true,
    receiveShadow: true
  },
  pineCone2: {
    kind: 'pineCone2',
    geometry: { type: 'cone', args: [0.35, 0.52, 8] },
    color: '#244b2a',
    roughness: 0.85,
    castShadow: true,
    receiveShadow: true
  },
  pineCone3: {
    kind: 'pineCone3',
    geometry: { type: 'cone', args: [0.24, 0.42, 8] },
    color: '#316136',
    roughness: 0.82,
    castShadow: true,
    receiveShadow: false
  },
  pineCone4: {
    kind: 'pineCone4',
    geometry: { type: 'cone', args: [0.13, 0.28, 7] },
    color: '#3d733f',
    roughness: 0.8,
    castShadow: true,
    receiveShadow: false
  },
  oakLobe1: {
    kind: 'oakLobe1',
    geometry: { type: 'dodecahedron', args: [0.26, 1] },
    color: '#1f3b1d',
    roughness: 0.92,
    flatShading: true,
    castShadow: true,
    receiveShadow: true
  },
  oakLobe2: {
    kind: 'oakLobe2',
    geometry: { type: 'dodecahedron', args: [0.25, 1] },
    color: '#254422',
    roughness: 0.9,
    flatShading: true,
    castShadow: true,
    receiveShadow: true
  },
  oakLobe3: {
    kind: 'oakLobe3',
    geometry: { type: 'dodecahedron', args: [0.23, 1] },
    color: '#31582a',
    roughness: 0.86,
    flatShading: true,
    castShadow: true,
    receiveShadow: true
  },
  oakLobe4: {
    kind: 'oakLobe4',
    geometry: { type: 'dodecahedron', args: [0.24, 1] },
    color: '#3b6730',
    roughness: 0.84,
    flatShading: true,
    castShadow: true,
    receiveShadow: true
  },
  oakLobe5: {
    kind: 'oakLobe5',
    geometry: { type: 'dodecahedron', args: [0.21, 1] },
    color: '#457435',
    roughness: 0.83,
    flatShading: true,
    castShadow: true,
    receiveShadow: false
  },
  oakLobe6: {
    kind: 'oakLobe6',
    geometry: { type: 'dodecahedron', args: [0.2, 1] },
    color: '#55843c',
    roughness: 0.8,
    flatShading: true,
    castShadow: true,
    receiveShadow: false
  }
};

export const TREE_PART_KINDS = Object.keys(TREE_PART_SPECS) as TreePartKind[];

export interface LocalNode {
  pos: [number, number, number];
  euler?: [number, number, number];
  scale?: [number, number, number];
}

export const nodeMatrix = (node: LocalNode): THREE.Matrix4 => {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(node.euler?.[0] ?? 0, node.euler?.[1] ?? 0, node.euler?.[2] ?? 0)
  );
  m.compose(
    new THREE.Vector3(node.pos[0], node.pos[1], node.pos[2]),
    q,
    new THREE.Vector3(node.scale?.[0] ?? 1, node.scale?.[1] ?? 1, node.scale?.[2] ?? 1)
  );
  return m;
};

export const chainMatrix = (nodes: LocalNode[]): THREE.Matrix4 => {
  const out = new THREE.Matrix4();
  for (const n of nodes) out.multiply(nodeMatrix(n));
  return out;
};

export interface TreePartLocal {
  kind: TreePartKind;
  treeIndex: number;
  /** Matriz por debajo del grupo del árbol (cadena de grupos/mallas del JSX, con sz aplicado). */
  local: THREE.Matrix4;
}

/**
 * Construye las matrices locales de todas las piezas de todos los árboles.
 * Réplica exacta de la jerarquía JSX anterior:
 * grupo del árbol → (disco | tronco | grupo de copa → subgrupos → mallas).
 */
export function buildTreePartLocals(trees: EnvTreeInput[]): TreePartLocal[] {
  const parts: TreePartLocal[] = [];
  const push = (kind: TreePartKind, treeIndex: number, nodes: LocalNode[]) =>
    parts.push({ kind, treeIndex, local: chainMatrix(nodes) });

  trees.forEach((tree, idx) => {
    const sz = treeSize(tree, idx);
    const archetype = classifyTree(tree, idx);

    // Disco de sombra en el suelo (z = 0.08 fijo, sin escalar con sz)
    push('shadowDisc', idx, [{ pos: [0, 0, 0.08], scale: [sz * 0.5, sz * 0.5, 1] }]);

    if (archetype === 'palm') {
      push('trunkPalm', idx, [
        { pos: [0, 0, sz * 0.4], euler: [Math.PI / 2, 0.08, 0], scale: [sz, sz, sz] }
      ]);
      const crown: LocalNode = { pos: [sz * 0.04, 0, sz * 0.8] };
      for (let c = 0; c < 3; c++) {
        const a = (c / 3) * Math.PI * 2;
        push('coconut', idx, [
          crown,
          {
            pos: [Math.cos(a) * sz * 0.06, Math.sin(a) * sz * 0.06, -sz * 0.05],
            scale: [sz, sz, sz]
          }
        ]);
      }
      for (let f = 0; f < 8; f++) {
        const fAng = (f / 8) * Math.PI * 2;
        const upper = f % 2 === 0;
        const frondGroup: LocalNode = { pos: crown.pos, euler: [0, 0, fAng] };
        push(upper ? 'frondAUpper' : 'frondALower', idx, [
          frondGroup,
          {
            pos: [sz * 0.18, 0, upper ? sz * 0.04 : -sz * 0.02],
            euler: [0, upper ? 0.18 : 0.34, 0],
            scale: [sz, sz, sz]
          }
        ]);
        push(upper ? 'frondBUpper' : 'frondBLower', idx, [
          frondGroup,
          {
            pos: [sz * 0.42, 0, upper ? -sz * 0.08 : -sz * 0.16],
            euler: [0, upper ? 0.62 : 0.78, 0],
            scale: [sz, sz, sz]
          }
        ]);
        push('frondC', idx, [
          frondGroup,
          {
            pos: [sz * 0.56, 0, upper ? -sz * 0.24 : -sz * 0.32],
            euler: [0, 1.08, 0],
            scale: [sz, sz, sz]
          }
        ]);
      }
    } else {
      push('trunk', idx, [
        { pos: [0, 0, sz * 0.24], euler: [Math.PI / 2, 0, 0], scale: [sz, sz, sz] }
      ]);
      if (archetype === 'pine') {
        const crown: LocalNode = { pos: [0, 0, sz * 0.44] };
        push('pineCone1', idx, [crown, { pos: [0, 0, 0], euler: [Math.PI / 2, 0, 0], scale: [sz, sz, sz] }]);
        push('pineCone2', idx, [
          crown,
          { pos: [0, 0, sz * 0.28], euler: [Math.PI / 2, 0, 0.4], scale: [sz, sz, sz] }
        ]);
        push('pineCone3', idx, [
          crown,
          { pos: [0, 0, sz * 0.52], euler: [Math.PI / 2, 0, 0.8], scale: [sz, sz, sz] }
        ]);
        push('pineCone4', idx, [
          crown,
          { pos: [0, 0, sz * 0.7], euler: [Math.PI / 2, 0, 1.2], scale: [sz, sz, sz] }
        ]);
      } else {
        const crown: LocalNode = { pos: [0, 0, sz * 0.46] };
        const lobes: { kind: TreePartKind; pos: [number, number, number]; mult: [number, number, number] }[] = [
          { kind: 'oakLobe1', pos: [-0.14, -0.12, -0.04], mult: [1.15, 1.05, 0.78] },
          { kind: 'oakLobe2', pos: [0.15, 0.11, -0.02], mult: [1.1, 1.0, 0.8] },
          { kind: 'oakLobe3', pos: [-0.18, 0.14, 0.12], mult: [1.05, 1.12, 0.88] },
          { kind: 'oakLobe4', pos: [0.18, -0.12, 0.14], mult: [1.12, 0.96, 0.86] },
          { kind: 'oakLobe5', pos: [0, -0.16, 0.16], mult: [1.0, 1.08, 0.84] },
          { kind: 'oakLobe6', pos: [0.05, 0.06, 0.28], mult: [1.06, 0.98, 0.82] }
        ];
        for (const lobe of lobes) {
          push(lobe.kind, idx, [
            crown,
            {
              pos: [lobe.pos[0] * sz, lobe.pos[1] * sz, lobe.pos[2] * sz],
              scale: [lobe.mult[0] * sz, lobe.mult[1] * sz, lobe.mult[2] * sz]
            }
          ]);
        }
      }
    }
  });

  return parts;
}

/** Matriz mundial de una pieza: grupo del árbol (posición + rotZ + balanceo) × local. */
export function composeTreeInstanceMatrix(
  tree: EnvTreeInput,
  idx: number,
  local: THREE.Matrix4,
  sway: { x: number; y: number },
  out: THREE.Matrix4
): THREE.Matrix4 {
  const group = nodeMatrix({
    pos: [tree.x, 500 - tree.y, 0],
    euler: [sway.x, sway.y, treeRotZ(idx)]
  });
  return out.multiplyMatrices(group, local);
}

/** Nº de <mesh> que montaba el JSX anterior para estos árboles (recuento «antes»). */
export function countLegacyTreeMeshes(trees: EnvTreeInput[]): number {
  return trees.reduce((acc, tree, idx) => {
    const a = classifyTree(tree, idx);
    // disco + tronco siempre; palmera: 3 cocos + 8 frondas × 3 cajas = 27; pino: 4 conos; roble: 6 lóbulos
    return acc + 2 + (a === 'palm' ? 27 : a === 'pine' ? 4 : 6);
  }, 0);
}

// ---------------------------------------------------------------------------
// Montañas del horizonte (anillo alpino)
// ---------------------------------------------------------------------------

export interface MountainPeak {
  mx: number;
  my: number;
  radius: number;
  height: number;
  hasSnowCap: boolean;
  fx: number;
  fy: number;
  rotMassif: number;
  rotFoothill: number;
}

/** Datos del anillo de montañas: réplica exacta del bucle procedural anterior. */
export function buildMountainPeaks(): MountainPeak[] {
  const peaks: MountainPeak[] = [];
  const count = 30;
  for (let m = 0; m < count; m++) {
    const ang = (m / count) * Math.PI * 2;
    // Apertura costera al sureste para la bahía de la marina
    if (ang > 4.15 && ang < 5.65) continue;
    const dist = 920 + ((m * 137) % 280);
    const radius = 155 + ((m * 73) % 135);
    const height = 150 + ((m * 89) % 185);
    const foothillDist = dist - 220;
    peaks.push({
      mx: 400 + Math.cos(ang) * dist,
      my: 250 + Math.sin(ang) * (dist * 0.85),
      radius,
      height,
      hasSnowCap: height > 235,
      fx: 400 + Math.cos(ang + 0.05) * foothillDist,
      fy: 250 + Math.sin(ang + 0.05) * (foothillDist * 0.85),
      rotMassif: (m * 0.7) % Math.PI,
      rotFoothill: (m * 1.1) % Math.PI
    });
  }
  return peaks;
}

// ---------------------------------------------------------------------------
// Skyline costero (edificios + balizas)
// ---------------------------------------------------------------------------

export interface SkylineBuilding {
  bx: number;
  by: number;
  bw: number;
  bd: number;
  bh: number;
}

/** Datos del skyline: réplica exacta del bucle procedural anterior (18 edificios). */
export function buildSkylineBuildings(): SkylineBuilding[] {
  const out: SkylineBuilding[] = [];
  for (let s = 0; s < 18; s++) {
    out.push({
      bx: 520 + s * 44 + ((s * 29) % 24),
      by: 690 + ((s * 53) % 90),
      bw: 20 + ((s * 19) % 22),
      bd: 18 + ((s * 13) % 16),
      bh: 68 + ((s * 47) % 140)
    });
  }
  return out;
}
