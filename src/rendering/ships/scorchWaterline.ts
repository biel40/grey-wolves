import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import type { Material } from '@babylonjs/core/Materials/material';
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase';
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer';
import type { SubMesh } from '@babylonjs/core/Meshes/subMesh';
import type { Scene } from '@babylonjs/core/scene';
import { DEFAULT_DIVE_VISUAL_CONFIG } from '../diveVisuals.ts';
import { NAVAL_FX_CONFIG } from '../naval/navalFxConfig.ts';
import type { Ocean } from '../ocean.ts';
import { OCEAN_BLAST_GLSL, OCEAN_WAVE_GLSL, OCEAN_WAVE_HEIGHT_GLSL } from '../oceanWaveGlsl.ts';
import { WAVE_COUNT } from '../waves.ts';

const WATERLINE_FEATHER_M = 0.04;

const fragmentDefinitions = /* glsl */ `
uniform float uTime;
uniform vec2 uFocusPos;
uniform vec4 uOceanGrid;
uniform vec4 uWaveDirAmp[${WAVE_COUNT}];
uniform vec4 uWaveFreq[${WAVE_COUNT}];
uniform float uDetailLevel;
uniform vec4 uNavalA[${NAVAL_FX_CONFIG.maxFoamPatches}];
uniform vec4 uNavalB[${NAVAL_FX_CONFIG.maxFoamPatches}];
uniform vec4 uNavalD[${NAVAL_FX_CONFIG.maxFoamPatches}];
uniform float uMaxBlastDisplacement;
uniform vec2 uScorchWaterline;

${OCEAN_WAVE_GLSL}
${OCEAN_WAVE_HEIGHT_GLSL}
${OCEAN_BLAST_GLSL}
`;

const clipScorch = /* glsl */ `
float cameraWaterCoverage = smoothstep(0.0, ${DEFAULT_DIVE_VISUAL_CONFIG.waterlineBlendM}, uScorchWaterline.x);
const float featherM = ${WATERLINE_FEATHER_M};
float maxWaveHeight = uScorchWaterline.y;
if (cameraWaterCoverage < 1.0 && vPositionW.y < maxWaveHeight + featherM) {
  float airCoverage = 0.0;
  if (vPositionW.y > -maxWaveHeight) {
    vec2 restXZ = oceanWaveRestPosition(vPositionW.xz);
    float seaHeight = oceanWaveDisplacement(restXZ).y;
    if (uMaxBlastDisplacement > 0.0) seaHeight += oceanBlastDisplacement(restXZ).height;
    airCoverage = smoothstep(0.0, featherM, vPositionW.y - seaHeight);
  }
  float scorchCoverage = mix(airCoverage, 1.0, cameraWaterCoverage);
  if (scorchCoverage <= 0.0) discard;
  alpha *= scorchCoverage;
}
`;

/** Clips the soft scorch edge at the waterline while retaining StandardMaterial lighting and fog. */
export class ScorchWaterline extends MaterialPluginBase {
  readonly #ocean: Ocean;

  constructor(material: Material, ocean: Ocean) {
    super(material, 'ScorchWaterline', 200);
    this.#ocean = ocean;
  }

  enable(): void {
    this._enable(true);
  }

  override getUniforms(): { externalUniforms: string[] } {
    return {
      externalUniforms: [
        'uTime',
        'uFocusPos',
        'uOceanGrid',
        'uWaveDirAmp',
        'uWaveFreq',
        'uDetailLevel',
        'uNavalA',
        'uNavalB',
        'uNavalD',
        'uMaxBlastDisplacement',
        'uScorchWaterline',
      ],
    };
  }

  override getCustomCode(shaderType: string): Record<string, string> | null {
    if (shaderType !== 'fragment') return null;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: fragmentDefinitions,
      CUSTOM_FRAGMENT_UPDATE_ALPHA: clipScorch,
    };
  }

  override bindForSubMesh(
    _buffer: UniformBuffer,
    _scene: Scene,
    _engine: AbstractEngine,
    subMesh: SubMesh,
  ): void {
    const effect = subMesh.effect;
    if (effect) this.#ocean.bindScorchWaterline(effect);
  }
}
