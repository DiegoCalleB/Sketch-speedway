import { describe, expect, it } from 'vitest';
import {
  CAR_LOD_CULLED,
  CAR_MESHES_PER_CAR,
  DEFAULT_CAR_LOD_THRESHOLDS,
  estimateVisibleCarMeshes,
  lodCapForQuality,
  selectCarLod,
  visibleCarMeshes
} from './carLod';

describe('carLod — selección de LOD del coche real con histéresis', () => {
  it('presupuesto de mallas: 102 por coche, LOD 1 oculta el micro detalle y LOD 2 también el medio', () => {
    expect(CAR_LOD_CULLED).toEqual({ 0: 0, 1: 20, 2: 58 });
    expect(visibleCarMeshes(0)).toBe(CAR_MESHES_PER_CAR);
    expect(visibleCarMeshes(1)).toBe(CAR_MESHES_PER_CAR - 20);
    expect(visibleCarMeshes(2)).toBe(CAR_MESHES_PER_CAR - 58);
    expect(estimateVisibleCarMeshes([0, 1, 2])).toBe(
      CAR_MESHES_PER_CAR + (CAR_MESHES_PER_CAR - 20) + (CAR_MESHES_PER_CAR - 58)
    );
  });

  it('primer plano (chase ~40 uds) es LOD 0 y la cenital de dibujo (~500) es LOD 2', () => {
    expect(selectCarLod(40, 0)).toBe(0);
    expect(selectCarLod(40, 2)).toBe(0);
    expect(selectCarLod(500, 0)).toBe(2);
    expect(selectCarLod(250, 0)).toBe(1);
  });

  it('histéresis: dentro de la banda [120..150] el nivel actual se mantiene', () => {
    expect(selectCarLod(135, 0)).toBe(0);
    expect(selectCarLod(135, 1)).toBe(1);
    expect(selectCarLod(DEFAULT_CAR_LOD_THRESHOLDS.highToMed, 0)).toBe(0);
    expect(selectCarLod(DEFAULT_CAR_LOD_THRESHOLDS.highToMed + 1, 0)).toBe(1);
    expect(selectCarLod(DEFAULT_CAR_LOD_THRESHOLDS.medToHigh - 1, 1)).toBe(0);
  });

  it('histéresis: dentro de la banda [300..350] no hay vaivén entre LOD 1 y 2', () => {
    expect(selectCarLod(325, 1)).toBe(1);
    expect(selectCarLod(325, 2)).toBe(2);
    expect(selectCarLod(351, 1)).toBe(2);
    expect(selectCarLod(299, 2)).toBe(1);
  });

  it('un teletransporte de cámara salta directo entre LOD 0 y LOD 2', () => {
    expect(selectCarLod(600, 0)).toBe(2);
    expect(selectCarLod(20, 2)).toBe(0);
  });

  it('qualityCap del gobernador solo puede hacer el LOD más grueso, nunca más fino', () => {
    expect(lodCapForQuality('high')).toBe(0);
    expect(lodCapForQuality('medium')).toBe(1);
    expect(lodCapForQuality('low')).toBe(2);
    expect(selectCarLod(30, 0, { qualityCap: 1 })).toBe(1);
    expect(selectCarLod(30, 0, { qualityCap: 2 })).toBe(2);
    expect(selectCarLod(600, 0, { qualityCap: 1 })).toBe(2);
  });

  it('forcedLod manda sobre distancia y cap', () => {
    expect(selectCarLod(600, 0, { forcedLod: 0 })).toBe(0);
    expect(selectCarLod(10, 2, { forcedLod: 2, qualityCap: 0 })).toBe(2);
  });

  it('distancias rotas (NaN) se tratan como lejos: LOD grueso, nunca un crash', () => {
    expect(selectCarLod(Number.NaN, 0)).toBe(2);
    expect(selectCarLod(-5, 1)).toBe(0);
  });
});
