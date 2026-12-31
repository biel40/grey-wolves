import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import type { Material } from '@babylonjs/core/Materials/material';
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase';
import type { BaseTexture } from '@babylonjs/core/Materials/Textures/baseTexture';
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer';
import { Vector4 } from '@babylonjs/core/Maths/math.vector';
import type { SubMesh } from '@babylonjs/core/Meshes/subMesh';
import type { Scene } from '@babylonjs/core/scene';
import { EMBLEM_COLUMNS, EMBLEM_SPOT, type Livery } from './liveries.ts';
import { PAINT } from './typeVIIC.ts';

const toLinear = (v: number): number => Math.pow(v / 255, 2.2);

/**
 * Repaints the shared hull atlas in the fragment shader, in hull coordinates: the atlas keeps its
 * plating, vents and wear while the coat, camouflage, dirt runs and emblem change per boat. One
 * set of textures therefore serves every Type VIIC in the scene.
 */
const LIVERY_GLSL = /* glsl */ `
{
  vec3 lp = vLiveryPos;
  // Rust and primer keep their own colour: only sound grey paint takes the new coat.
  float lvSound = (1.0 - smoothstep(0.015, 0.085, surfaceAlbedo.r - surfaceAlbedo.b))
    * smoothstep(-0.35, 0.05, lp.y);
  float lvMix = 0.0;
  if (uLiveryWear.w > 1.5) {
    float n = lvNoise(lp.zy * vec2(0.36, 0.62) + uLiverySecond.w)
      + 0.5 * lvNoise(lp.zy * vec2(0.75, 1.1) + sign(lp.x) * 7.3 + uLiverySecond.w);
    lvMix = smoothstep(0.74, 0.8, n);
  } else if (uLiveryWear.w > 0.5) {
    float edge = lp.z * 0.115 + lp.y * 0.21 * sign(lp.x) + uLiverySecond.w
      + 0.16 * lvNoise(lp.zy * vec2(0.3, 0.55));
    lvMix = smoothstep(0.47, 0.53, abs(fract(edge) - 0.5) * 2.0);
  }
  vec3 lvCoat = mix(uLiveryBase.rgb, uLiverySecond.rgb, lvMix);
  float lvPatch = lvNoise(lp.zy * vec2(0.55, 0.9) - uLiverySecond.w);
  lvCoat *= 0.9 + 0.2 * lvPatch;
  float lvLuma = dot(surfaceAlbedo, vec3(0.333));
  lvCoat = mix(lvCoat, vec3(dot(lvCoat, vec3(0.333))) + 0.05, uLiveryBase.w * (0.5 + 0.5 * lvPatch));
  surfaceAlbedo = mix(surfaceAlbedo, surfaceAlbedo * lvCoat / uLiveryRef.x, lvSound);

  // Runs drawn down by the water: narrow along the hull, long down its side.
  float lvRun = lvNoise(vec2(lp.z * 5.5, lp.y * 0.55 + lp.x) + uLiverySecond.w);
  float lvFine = lvNoise(vec2(lp.z * 17.0, lp.y * 1.7));
  float lvSide = smoothstep(-0.2, 0.3, lp.y);
  float lvDirt = uLiveryWear.z * smoothstep(0.45, 0.9, lvRun) * (0.55 + 0.45 * lvFine) * lvSide;
  surfaceAlbedo *= 1.0 - 0.5 * lvDirt;
  float lvRust = uLiveryWear.x * smoothstep(0.66, 0.92, lvNoise(vec2(lp.z * 6.4, lp.y * 0.6) - 5.0))
    * (0.4 + 0.6 * lvFine) * lvSide;
  surfaceAlbedo = mix(surfaceAlbedo, vec3(0.17, 0.052, 0.018), lvRust * 0.55);
  float lvSalt = uLiveryWear.y * smoothstep(0.35, 0.85, lvPatch * 0.6 + lvFine * 0.5)
    * smoothstep(-0.1, 0.25, lp.y) * (1.0 - smoothstep(0.7, 2.6, lp.y));
  surfaceAlbedo = mix(surfaceAlbedo, vec3(0.55, 0.57, 0.56), lvSalt * 0.34);

  #ifdef LIVERY_EMBLEM
  vec2 lvUv = vec2(lp.z - uLiveryEmblem.x, lp.y - uLiveryEmblem.y) / uLiveryEmblem.z + 0.5;
  if (abs(lp.x) > uLiveryRef.y && lvUv.x > 0.0 && lvUv.x < 1.0 && lvUv.y > 0.0 && lvUv.y < 1.0) {
    vec4 lvArt = texture2D(liveryEmblems,
      vec2((lvUv.x * 0.98 + 0.01 + uLiveryEmblem.w) / ${EMBLEM_COLUMNS}.0, lvUv.y));
    // Brushed on over rough steel, then months of spray.
    float lvWorn = smoothstep(0.2, 0.62, lvFine * 0.65 + lvPatch * 0.5);
    vec3 lvInk = pow(lvArt.rgb, vec3(2.2)) * (0.75 + 0.3 * lvPatch);
    surfaceAlbedo = mix(surfaceAlbedo, lvInk, lvArt.a * (0.22 + 0.68 * lvWorn));
  }
  #endif
}
`;

const NOISE_GLSL = /* glsl */ `
varying vec3 vLiveryPos;
#ifdef LIVERY_EMBLEM
uniform sampler2D liveryEmblems;
#endif
float lvHash(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}
float lvNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(lvHash(i), lvHash(i + vec2(1.0, 0.0)), f.x),
    mix(lvHash(i + vec2(0.0, 1.0)), lvHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
`;

const PATTERN = { plain: 0, bands: 1, blotches: 2 } as const;

export class LiveryPlugin extends MaterialPluginBase {
  readonly #base = new Vector4();
  readonly #second = new Vector4();
  readonly #wear = new Vector4();
  readonly #emblem = new Vector4();
  readonly #ref = new Vector4();
  readonly #emblems: BaseTexture | null;

  constructor(material: Material, livery: Livery, emblems: BaseTexture | null) {
    super(material, 'BoatLivery', 205, { LIVERY_EMBLEM: false });
    const [r, g, b] = livery.base.map(toLinear) as [number, number, number];
    const [r2, g2, b2] = livery.second.map(toLinear) as [number, number, number];
    this.#base.set(r, g, b, livery.fade);
    this.#second.set(r2, g2, b2, livery.seed);
    this.#wear.set(livery.rust, livery.salt, livery.grime, PATTERN[livery.pattern]);
    this.#emblem.set(EMBLEM_SPOT.z, EMBLEM_SPOT.y, EMBLEM_SPOT.sizeM, livery.emblem);
    this.#ref.set(toLinear(PAINT.dunkelgrau51[1]), EMBLEM_SPOT.minX, 0, 0);
    this.#emblems = emblems;
    this._enable(true);
  }

  override prepareDefines(defines: Record<string, unknown>): void {
    defines['LIVERY_EMBLEM'] = this.#emblems !== null;
  }

  override isReadyForSubMesh(): boolean {
    return this.#emblems === null || this.#emblems.isReadyOrNotBlocking();
  }

  override getSamplers(samplers: string[]): void {
    samplers.push('liveryEmblems');
  }

  override hasTexture(texture: BaseTexture): boolean {
    return this.#emblems === texture;
  }

  override getUniforms(): {
    ubo: { name: string; size: number; type: string }[];
    fragment: string;
  } {
    const names = ['uLiveryBase', 'uLiverySecond', 'uLiveryWear', 'uLiveryEmblem', 'uLiveryRef'];
    return {
      ubo: names.map((name) => ({ name, size: 4, type: 'vec4' })),
      fragment: names.map((name) => `uniform vec4 ${name};`).join('\n'),
    };
  }

  override bindForSubMesh(
    uniformBuffer: UniformBuffer,
    _scene: Scene,
    _engine: AbstractEngine,
    subMesh: SubMesh,
  ): void {
    uniformBuffer.updateVector4('uLiveryBase', this.#base);
    uniformBuffer.updateVector4('uLiverySecond', this.#second);
    uniformBuffer.updateVector4('uLiveryWear', this.#wear);
    uniformBuffer.updateVector4('uLiveryEmblem', this.#emblem);
    uniformBuffer.updateVector4('uLiveryRef', this.#ref);
    if (this.#emblems) subMesh.effect?.setTexture('liveryEmblems', this.#emblems);
  }

  override getCustomCode(shaderType: string): Record<string, string> | null {
    return shaderType === 'vertex'
      ? {
          CUSTOM_VERTEX_DEFINITIONS: 'varying vec3 vLiveryPos;',
          CUSTOM_VERTEX_MAIN_END: 'vLiveryPos = position;',
        }
      : {
          CUSTOM_FRAGMENT_DEFINITIONS: NOISE_GLSL,
          CUSTOM_FRAGMENT_UPDATE_ALPHA: LIVERY_GLSL,
        };
  }
}
