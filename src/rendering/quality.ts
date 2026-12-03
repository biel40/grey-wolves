import type { GraphicsQuality } from '../core/visualSettings.ts';

/**
 * Tunable graphics quality profiles. All rendering budgets (texture resolution,
 * LOD switch distance, ocean grid tessellation, wake/detail toggles and DPR cap)
 * live here rather than being hard-coded across rendering modules.
 */
export interface QualityProfile {
  readonly id: GraphicsQuality;
  /** Target U-boat paint atlas resolution (px, power of two). */
  readonly uboatTextureSize: number;
  /** Fast initial texture size shown synchronously before the worker upgrades it. */
  readonly initialTextureSize: number;
  /** Multiplier on LOD hand-over distances (< 1 drops to coarser LODs sooner). */
  readonly lodDistanceScale: number;
  /** Subdivisions per side of the displaced ocean mesh. */
  readonly oceanSubdivisions: number;
  /** Upper bound for devicePixelRatio. */
  readonly maxPixelRatio: number;
  /** Anisotropic filtering level for U-boat and ocean textures. */
  readonly anisotropy: number;
  /** Enable tiling micro-detail map on painted steel. */
  readonly detailMap: boolean;
  /** Enable dynamic bow foam and stern wake ribbons. */
  readonly wakeAndFoam: boolean;
  /** Enable PBR clear-coat water film for hull wetness. */
  readonly wetnessClearCoat: boolean;
  /** Emission scale for dive foam, bubbles, vent spray and runoff (0 disables them). */
  readonly diveEffectsScale: number;
  /** Particle emission scale for naval explosions, smoke, fire and bubbles (budgets stay fixed). */
  readonly navalFxScale: number;
  /** Seabed chunk grid radius (chunks from center along each axis). */
  readonly seabedChunkRadius: number;
  /** Near-LOD seabed mesh subdivisions per chunk side (must be divisible by 4 for 2:1 LOD stitching). */
  readonly seabedNearSubdivisions: number;
  /** Emission scale for suspended underwater particles and seabed sediment clouds. */
  readonly underwaterParticlesScale: number;
  /** Detail tier for camera lens water-crossing droplets & sheet runoff (0 = low, 1 = medium, 2 = high). */
  readonly cameraWetnessTier: 0 | 1 | 2;
}

export const QUALITY_PROFILES: Readonly<Record<GraphicsQuality, QualityProfile>> = Object.freeze({
  low: Object.freeze({
    id: 'low',
    uboatTextureSize: 512,
    initialTextureSize: 256,
    lodDistanceScale: 0.55,
    oceanSubdivisions: 48,
    maxPixelRatio: 1.0,
    anisotropy: 2,
    detailMap: false,
    wakeAndFoam: false,
    wetnessClearCoat: false,
    diveEffectsScale: 0.35,
    navalFxScale: 0.4,
    seabedChunkRadius: 2,
    seabedNearSubdivisions: 16,
    underwaterParticlesScale: 0.35,
    cameraWetnessTier: 0,
  }),
  medium: Object.freeze({
    id: 'medium',
    uboatTextureSize: 1024,
    initialTextureSize: 256,
    lodDistanceScale: 0.9,
    oceanSubdivisions: 80,
    maxPixelRatio: 1.25,
    anisotropy: 4,
    detailMap: true,
    wakeAndFoam: true,
    wetnessClearCoat: true,
    diveEffectsScale: 0.65,
    navalFxScale: 0.7,
    seabedChunkRadius: 3,
    seabedNearSubdivisions: 24,
    underwaterParticlesScale: 0.65,
    cameraWetnessTier: 1,
  }),
  high: Object.freeze({
    id: 'high',
    uboatTextureSize: 2048,
    initialTextureSize: 256,
    lodDistanceScale: 1.25,
    oceanSubdivisions: 112,
    maxPixelRatio: 1.5,
    anisotropy: 8,
    detailMap: true,
    wakeAndFoam: true,
    wetnessClearCoat: true,
    diveEffectsScale: 1,
    navalFxScale: 1,
    seabedChunkRadius: 3,
    seabedNearSubdivisions: 32,
    underwaterParticlesScale: 1,
    cameraWetnessTier: 2,
  }),
});

export function getQualityProfile(quality: GraphicsQuality): QualityProfile {
  return QUALITY_PROFILES[quality];
}
