import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  classifyTree,
  treeSize,
  treeRotZ,
  getTreeSway,
  buildTreePartLocals,
  composeTreeInstanceMatrix,
  countLegacyTreeMeshes,
  buildMountainPeaks,
  buildSkylineBuildings,
  TREE_PART_SPECS,
  EnvTreeInput
} from './envInstances';
import { TRACKS } from './tracks';

const palm: EnvTreeInput = { x: 100, y: 60, size: 20, type: 'leaf' };
const pine: EnvTreeInput = { x: 200, y: 80, size: 18, type: 'pine' };
const oak: EnvTreeInput = { x: 300, y: 120, size: 16, type: 'leaf' };

const countByKind = (trees: EnvTreeInput[]) => {
  const counts = new Map<string, number>();
  for (const p of buildTreePartLocals(trees)) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1);
  return counts;
};

describe('classifyTree — clasificación histórica del JSX', () => {
  it('cada 3er árbol es palmera aunque su tipo sea pine', () => {
    expect(classifyTree(pine, 0)).toBe('palm');
    expect(classifyTree(pine, 3)).toBe('palm');
    expect(classifyTree(oak, 6)).toBe('palm');
  });
  it('el resto: pine → pino, leaf → roble', () => {
    expect(classifyTree(pine, 1)).toBe('pine');
    expect(classifyTree(pine, 2)).toBe('pine');
    expect(classifyTree(oak, 1)).toBe('oak');
    expect(classifyTree(oak, 4)).toBe('oak');
  });
});

describe('buildTreePartLocals — nº de instancias = nº de piezas anteriores', () => {
  it('palmera: 29 piezas (disco + tronco + 3 cocos + 8×3 frondas)', () => {
    const parts = buildTreePartLocals([palm]);
    expect(parts).toHaveLength(29);
    const counts = countByKind([palm]);
    expect(counts.get('shadowDisc')).toBe(1);
    expect(counts.get('trunkPalm')).toBe(1);
    expect(counts.get('coconut')).toBe(3);
    expect(counts.get('frondAUpper')).toBe(4);
    expect(counts.get('frondALower')).toBe(4);
    expect(counts.get('frondBUpper')).toBe(4);
    expect(counts.get('frondBLower')).toBe(4);
    expect(counts.get('frondC')).toBe(8);
  });
  it('pino: 6 piezas (disco + tronco + 4 conos)', () => {
    const parts = buildTreePartLocals([palm, pine]);
    const pineParts = parts.filter((p) => p.treeIndex === 1);
    expect(pineParts).toHaveLength(6);
    expect(countByKind([palm, pine]).get('pineCone3')).toBe(1);
  });
  it('roble: 8 piezas (disco + tronco + 6 lóbulos)', () => {
    const parts = buildTreePartLocals([palm, oak]);
    const oakParts = parts.filter((p) => p.treeIndex === 1);
    expect(oakParts).toHaveLength(8);
  });
  it('el total de instancias coincide con el recuento de mallas del JSX anterior', () => {
    const ovalTrees = TRACKS.find((t) => t.id === 'oval')!.trees as EnvTreeInput[];
    const sets: EnvTreeInput[][] = [[palm], [palm, pine, oak], ovalTrees];
    for (const set of sets) {
      expect(buildTreePartLocals(set)).toHaveLength(countLegacyTreeMeshes(set));
    }
  });
  it('todos los circuitos reales: instancias = mallas anteriores, por circuito', () => {
    for (const track of TRACKS) {
      const trees = (track.trees ?? []) as EnvTreeInput[];
      expect(buildTreePartLocals(trees)).toHaveLength(countLegacyTreeMeshes(trees));
    }
  });
});

describe('matrices de instancia — posición y determinismo', () => {
  it('el tronco de un pino queda en [x, 500-y, sz*0.24] con la escala histórica', () => {
    const trees = [palm, pine];
    const parts = buildTreePartLocals(trees);
    const trunk = parts.find((p) => p.kind === 'trunk' && p.treeIndex === 1)!;
    const m = composeTreeInstanceMatrix(pine, 1, trunk.local, { x: 0, y: 0 }, new THREE.Matrix4());
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    m.decompose(pos, quat, scale);
    const sz = treeSize(pine, 1);
    expect(pos.x).toBeCloseTo(pine.x, 5);
    expect(pos.y).toBeCloseTo(500 - pine.y, 5);
    expect(pos.z).toBeCloseTo(sz * 0.24, 5);
    expect(scale.x).toBeCloseTo(sz, 5);
  });
  it('el disco de sombra queda a z = 0.08 fijo y con radio sz*0.5', () => {
    const parts = buildTreePartLocals([palm]);
    const disc = parts.find((p) => p.kind === 'shadowDisc')!;
    const m = composeTreeInstanceMatrix(palm, 0, disc.local, { x: 0, y: 0 }, new THREE.Matrix4());
    const pos = new THREE.Vector3();
    const scale = new THREE.Vector3();
    m.decompose(pos, new THREE.Quaternion(), scale);
    expect(pos.z).toBeCloseTo(0.08, 6);
    expect(scale.x).toBeCloseTo(treeSize(palm, 0) * 0.5, 5);
  });
  it('todas las matrices caen dentro del mundo del circuito (x 0..800, y 0..500)', () => {
    for (const track of TRACKS) {
      const trees = (track.trees ?? []) as EnvTreeInput[];
      for (const part of buildTreePartLocals(trees)) {
        const tree = trees[part.treeIndex];
        const m = composeTreeInstanceMatrix(tree, part.treeIndex, part.local, { x: 0, y: 0 }, new THREE.Matrix4());
        const e = m.elements;
        expect(e[12]).toBeGreaterThanOrEqual(-tree.size);
        expect(e[12]).toBeLessThanOrEqual(800 + tree.size);
        expect(e[13]).toBeGreaterThanOrEqual(-tree.size);
        expect(e[13]).toBeLessThanOrEqual(500 + tree.size);
      }
    }
  });
  it('determinismo: dos generaciones producen matrices idénticas', () => {
    const trees = [palm, pine, oak];
    const a = buildTreePartLocals(trees);
    const b = buildTreePartLocals(trees);
    expect(a).toHaveLength(b.length);
    a.forEach((part, i) => {
      expect(part.kind).toBe(b[i].kind);
      part.local.elements.forEach((v, j) => expect(v).toBeCloseTo(b[i].local.elements[j], 10));
    });
  });
  it('el balanceo rota el grupo sobre su origen: desplazamiento milimétrico, como el sway anterior', () => {
    const parts = buildTreePartLocals([palm]);
    const trunk = parts.find((p) => p.kind === 'trunkPalm')!;
    const still = composeTreeInstanceMatrix(palm, 0, trunk.local, { x: 0, y: 0 }, new THREE.Matrix4());
    const sway = getTreeSway(0, 1.234);
    const moved = composeTreeInstanceMatrix(palm, 0, trunk.local, sway, new THREE.Matrix4());
    // La pieza se desplaza solo por la rotación del grupo sobre su origen:
    // ≤0.014 rad × ~7 uds. de altura del tronco ≈ 0.1 uds. (igual que el sway por grupo anterior)
    expect(Math.abs(moved.elements[12] - still.elements[12])).toBeLessThan(0.15);
    expect(Math.abs(moved.elements[13] - still.elements[13])).toBeLessThan(0.15);
    expect(Math.abs(moved.elements[14] - still.elements[14])).toBeLessThan(0.15);
    const differs = still.elements.some((v, i) => Math.abs(v - moved.elements[i]) > 1e-6);
    expect(differs).toBe(true);
    expect(Math.abs(sway.x)).toBeLessThanOrEqual(0.014);
    expect(Math.abs(sway.y)).toBeLessThanOrEqual(0.012);
  });
  it('la rotación Z del grupo es la histórica por índice', () => {
    expect(treeRotZ(0)).toBe(0);
    expect(treeRotZ(1)).toBeCloseTo((53 * Math.PI) / 180, 10);
  });
});

describe('specs de piezas — sombras como en las mallas individuales', () => {
  it('troncos, conos y lóbulos proyectan sombra; cocos y fronda C no', () => {
    expect(TREE_PART_SPECS.trunk.castShadow).toBe(true);
    expect(TREE_PART_SPECS.trunkPalm.castShadow).toBe(true);
    expect(TREE_PART_SPECS.pineCone1.castShadow).toBe(true);
    expect(TREE_PART_SPECS.oakLobe6.castShadow).toBe(true);
    expect(TREE_PART_SPECS.frondAUpper.castShadow).toBe(true);
    expect(TREE_PART_SPECS.coconut.castShadow).toBe(false);
    expect(TREE_PART_SPECS.frondC.castShadow).toBe(false);
    expect(TREE_PART_SPECS.shadowDisc.castShadow).toBe(false);
  });
  it('hay 19 tipos de pieza → como máximo 19 draw calls de árboles por escena', () => {
    expect(Object.keys(TREE_PART_SPECS)).toHaveLength(19);
  });
});

describe('montañas y skyline — datos procedurales históricos', () => {
  it('el anillo tiene 23 picos (30 menos la apertura costera de 7)', () => {
    const peaks = buildMountainPeaks();
    expect(peaks).toHaveLength(23);
    for (const pk of peaks) {
      expect(pk.hasSnowCap).toBe(pk.height > 235);
      const d = Math.hypot(pk.mx - 400, (pk.my - 250) / 0.85);
      expect(d).toBeGreaterThanOrEqual(920 - 1);
      expect(d).toBeLessThanOrEqual(1200 + 1);
    }
  });
  it('el skyline tiene 18 edificios deterministas', () => {
    const a = buildSkylineBuildings();
    const b = buildSkylineBuildings();
    expect(a).toHaveLength(18);
    expect(a).toEqual(b);
    expect(a[0]).toEqual({ bx: 520, by: 690, bw: 20, bd: 18, bh: 68 });
  });
});
