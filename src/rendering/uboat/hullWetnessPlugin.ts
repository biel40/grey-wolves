import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import type { Material } from '@babylonjs/core/Materials/material';
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase';
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer';
import { Vector4 } from '@babylonjs/core/Maths/math.vector';
import type { SubMesh } from '@babylonjs/core/Meshes/subMesh';
import type { Scene } from '@babylonjs/core/scene';

/**
 * Look of a wet Type VIIC hull. Provisional art direction; every value is a rendering option.
 */
export interface HullWetnessConfig {
  /** Albedo multiplier of fully wet intact paint (water film over a sealed surface). */
  readonly paintDarken: number;
  /** Albedo multiplier of fully wet porous surfaces (rust, salt crust, timber soak up water). */
  readonly porousDarken: number;
  /** Roughness multiplier of wet paint: a thin water film turns matte paint satin. */
  readonly paintRoughness: number;
  /** Roughness multiplier of wet porous surfaces: they darken but stay comparatively dull. */
  readonly porousRoughness: number;
  /** Height (m) above the local wave surface that wave wash keeps soaked when stopped. */
  readonly splashBandM: number;
  /** Extra soaked height (m) per m/s of speed (bow wave and spray climbing the casing). */
  readonly splashBandPerMps: number;
  /** Cap of the soaked band (m). */
  readonly maxSplashBandM: number;
  /** Amplitude (m) of the irregular wet/dry edge so the film never reads as a ruled line. */
  readonly edgeIrregularityM: number;
}

export const DEFAULT_HULL_WETNESS_CONFIG: HullWetnessConfig = Object.freeze({
  paintDarken: 0.8,
  porousDarken: 0.6,
  paintRoughness: 0.5,
  porousRoughness: 0.78,
  splashBandM: 0.28,
  splashBandPerMps: 0.07,
  maxSplashBandM: 1.1,
  edgeIrregularityM: 0.12,
});

/**
 * Wet film by height above the sea, injected where the PBR shader has resolved roughness and the
 * metallic-workflow diffuse albedo. Soaked below the local wave surface and through the splash
 * band above it, then the residual soak (`uHullWet.x`) left by a dive while the casing dries.
 * The weathering mask in the ORM alpha marks porous texels (rust, salt, timber).
 */
const WET_FILM_GLSL = /* glsl */ `
$0
{
  #ifdef HULLWET_OPTICS
  float hwSeaY = opticsApproxWaveY(vPositionW.xz, uOpticsParamsC.x);
  #else
  float hwSeaY = uHullWet.y;
  #endif
  float hwEdge = (sin(vPositionW.x * 3.7 + vPositionW.z * 1.3 + uHullWet.w * 0.8)
    + 0.6 * sin(vPositionW.z * 7.9 - vPositionW.x * 2.1 - uHullWet.w * 1.1)) * uHullWetLook2.x;
  float hwAbove = vPositionW.y - hwSeaY - hwEdge;
  float hwBand = 1.0 - smoothstep(0.0, max(0.05, uHullWet.z), hwAbove);
  float hwWet = clamp(max(uHullWet.x, hwBand), 0.0, 1.0);
  float hwPorous = 0.0;
  #ifdef REFLECTIVITY
  hwPorous = surfaceMetallicOrReflectivityColorMap.a;
  #endif
  #ifdef METALLICWORKFLOW
  reflectivityOut.surfaceAlbedo *= mix(1.0, mix(uHullWetLook.x, uHullWetLook.y, hwPorous), hwWet);
  #endif
  roughness *= mix(1.0, mix(uHullWetLook.z, uHullWetLook.w, hwPorous), hwWet);
  microSurface = 1.0 - roughness;
}
`;

/**
 * Per-fragment hull wetness for the U-boat PBR materials (paint and deck timber): a dark, glossy
 * band at the waterline that follows the waves, soaked submerged surfaces and gradual drying.
 * It never draws a second water surface; it only changes the hull's own albedo and roughness.
 */
export class HullWetnessPlugin extends MaterialPluginBase {
  /** x residual soak 0..1, y sea surface world Y at the boat, z splash band (m), w time (s). */
  readonly wet = new Vector4(0.2, 0, DEFAULT_HULL_WETNESS_CONFIG.splashBandM, 0);
  /** x/y wet albedo multipliers (paint, porous), z/w wet roughness multipliers (paint, porous). */
  readonly look = new Vector4();
  /** x edge irregularity (m). */
  readonly look2 = new Vector4();
  #useOpticsWaves = false;

  constructor(material: Material, config: HullWetnessConfig = DEFAULT_HULL_WETNESS_CONFIG) {
    super(material, 'HullWetness', 210, { HULLWET_OPTICS: false });
    this.setConfig(config);
    this._enable(true);
  }

  setConfig(config: HullWetnessConfig): void {
    this.look.set(
      config.paintDarken,
      config.porousDarken,
      config.paintRoughness,
      config.porousRoughness,
    );
    this.look2.set(config.edgeIrregularityM, 0, 0, 0);
  }

  /** Samples the shared ocean height field in the shader (needs `UnderwaterOpticsPlugin`). */
  useOpticsWaves(enabled: boolean): void {
    if (this.#useOpticsWaves === enabled) return;
    this.#useOpticsWaves = enabled;
    this.markAllDefinesAsDirty();
  }

  override prepareDefines(defines: Record<string, unknown>): void {
    defines['HULLWET_OPTICS'] = this.#useOpticsWaves;
  }

  override getUniforms(): {
    ubo: { name: string; size: number; type: string }[];
    fragment: string;
  } {
    return {
      ubo: [
        { name: 'uHullWet', size: 4, type: 'vec4' },
        { name: 'uHullWetLook', size: 4, type: 'vec4' },
        { name: 'uHullWetLook2', size: 4, type: 'vec4' },
      ],
      fragment: /* glsl */ `
uniform vec4 uHullWet;
uniform vec4 uHullWetLook;
uniform vec4 uHullWetLook2;
`,
    };
  }

  override bindForSubMesh(
    uniformBuffer: UniformBuffer,
    _scene: Scene,
    _engine: AbstractEngine,
    _subMesh: SubMesh,
  ): void {
    uniformBuffer.updateVector4('uHullWet', this.wet);
    uniformBuffer.updateVector4('uHullWetLook', this.look);
    uniformBuffer.updateVector4('uHullWetLook2', this.look2);
  }

  override getCustomCode(shaderType: string): Record<string, string> | null {
    if (shaderType !== 'fragment') return null;
    return {
      '!float roughness=reflectivityOut\\.roughness;': WET_FILM_GLSL,
    };
  }
}

/** Height (m) of the soaked band above the waves for a boat speed (m/s). Pure. */
export function splashBandM(speedMps: number, config = DEFAULT_HULL_WETNESS_CONFIG): number {
  return Math.min(
    config.maxSplashBandM,
    config.splashBandM + Math.abs(speedMps) * config.splashBandPerMps,
  );
}
