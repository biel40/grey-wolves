import type { Camera } from '@babylonjs/core/Cameras/camera';
import { Constants } from '@babylonjs/core/Engines/constants';
import { Effect } from '@babylonjs/core/Materials/effect';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector4 } from '@babylonjs/core/Maths/math.vector';
import { PostProcess } from '@babylonjs/core/PostProcesses/postProcess';
import type { Disposable } from '../core/lifecycle.ts';
import type { CameraWetnessState } from './cameraWetness.ts';
import type { LightingConfig } from './lighting.ts';
import type { QualityProfile } from './quality.ts';

const SHADER_NAME = 'greyWolvesCameraWetness';

/**
 * UBOAT-inspired screen-space camera lens water exit post-process shader:
 * - Water -> Air exit: wavy downward-draining water sheet + multi-layer gravity-driven
 *   refractive droplets and trailing rivulets that bend the scene behind them, catch subtle
 *   North Atlantic sky/sun specular highlights, and smoothly evaporate.
 * - Automatically detaches when dry (zero GPU cost in steady-state surface/deep play).
 */
const FRAGMENT_SHADER = /* glsl */ `
precision highp float;

varying vec2 vUV;
uniform sampler2D textureSampler;

uniform vec4 uWetParams;    // (droplets, sheet, sheetProgress, dripOffset)
uniform vec2 uLensParams;   // (seed, detailTier)
uniform vec4 uViewParams;   // (aspect, timeS, lightIntensity, invHeight)
uniform vec3 uSunColor;
uniform vec3 uWaterTint;

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

vec3 hash32(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yzz) * p3.zyx);
}

/**
 * Procedural gravity-sliding droplet + wet rivulet layer.
 * Returns vec3(refractionGradX, refractionGradY, coverageMask).
 */
vec3 dropletLayer(
  vec2 p,
  vec2 grid,
  float drip,
  float wetness,
  float seedOff,
  float colSpeedMin,
  float colSpeedSpan,
  float trailStrength
) {
  float colX = p.x * grid.x;
  float colId = floor(colX);
  float colRnd = hash11(colId * 1.37 + seedOff * 17.3);
  float colSpeed = colSpeedMin + colSpeedSpan * colRnd;

  // Scroll cell coordinates upward so each droplet slides smoothly DOWN screen (-Y).
  float shiftedY = (p.y + drip * colSpeed + colRnd * 4.31) * grid.y;
  vec2 id = vec2(colId, floor(shiftedY));
  vec2 st = vec2(fract(colX) - 0.5, fract(shiftedY) - 0.5);

  vec3 rnd = hash32(id + vec2(seedOff * 3.1, seedOff * 7.7));

  // Progressive evaporation: sparser drops vanish first as wetness approaches 0.
  float life = smoothstep(rnd.z * 0.52, rnd.z * 0.52 + 0.36, wetness);
  if (life < 0.001) return vec3(0.0);

  // Organic lateral wiggle along the glass surface.
  float wigglePhase = p.y * 8.5 + rnd.x * 6.28318 + colRnd * 5.0;
  float wiggle = sin(wigglePhase) * 0.085 + sin(wigglePhase * 2.1 + 1.3) * 0.035;
  float dropX = clamp((rnd.x - 0.5) * 0.44 + wiggle, -0.32, 0.32);
  float dropY = (rnd.y - 0.5) * 0.34;

  // Aspect-normalized delta from droplet center (cell is taller than wide for rivulet room).
  vec2 d = st - vec2(dropX, dropY);
  float cellRatio = grid.x / grid.y;
  vec2 dCircle = vec2(d.x, d.y * cellRatio);

  // Subtle gravity teardrop elongation: slightly fuller at bottom, tapered upward.
  float radius = (0.145 + 0.115 * rnd.z) * (0.48 + 0.52 * life);
  vec2 dTear = dCircle;
  dTear.y *= (dTear.y > 0.0) ? 0.76 : 1.08;
  float dist = length(dTear);

  float dropMask = smoothstep(radius, radius * 0.28, dist) * life;
  vec2 dropNorm = (dTear / max(radius, 0.001)) * dropMask;

  // Narrow wet rivulet & residual micro-beads sitting ABOVE the sliding drop (d.y > 0).
  vec2 trailNorm = vec2(0.0);
  float trailMask = 0.0;
  if (trailStrength > 0.001 && d.y > 0.0) {
    float trailLen = clamp(0.45 - dropY, 0.08, 0.65);
    float tAlong = clamp(d.y / trailLen, 0.0, 1.0);
    float trailW = radius * (0.34 - 0.24 * tAlong);
    float xTrail = abs(d.x);
    float tBand = smoothstep(trailW, trailW * 0.2, xTrail) * (1.0 - tAlong) * (1.0 - tAlong);
    // Tiny clinging micro-beads left in the drop's wake.
    float beadCell = fract(d.y * 7.5 + rnd.y * 3.0) - 0.5;
    float beadDist = length(vec2(d.x, beadCell * 0.14));
    float bead = smoothstep(radius * 0.24, radius * 0.06, beadDist) * (1.0 - tAlong * 0.85);
    trailMask = max(tBand * 0.42, bead * 0.68) * trailStrength * life;
    trailNorm = vec2(d.x / max(trailW, 0.002), beadCell * 0.5) * trailMask * 0.42;
  }

  float mask = clamp(dropMask + trailMask * (1.0 - dropMask), 0.0, 1.0);
  vec2 normal = dropNorm + trailNorm * (1.0 - dropMask);
  return vec3(normal, mask);
}

void main(void) {
  float droplets = uWetParams.x;
  float sheet = uWetParams.y;
  float sheetProgress = uWetParams.z;
  float dripOffset = uWetParams.w;

  float seed = uLensParams.x;
  float detailTier = uLensParams.y;

  float aspect = uViewParams.x;
  float timeS = uViewParams.y;
  float lightInt = uViewParams.z;
  float invH = uViewParams.w;

  // Aspect-corrected centered coordinates: p.y in [-0.5, 0.5].
  vec2 p = vec2((vUV.x - 0.5) * aspect, vUV.y - 0.5);
  float radial = length(vec2(p.x / max(aspect, 1.0), p.y)) * 2.0;
  // Slightly richer wetness around outer glass while preserving clear central sightline.
  float peripheryWeight = 0.74 + 0.36 * smoothstep(0.18, 1.05, radial);

  vec2 refractOffset = vec2(0.0);
  float specMask = 0.0;
  float rimDark = 0.0;
  float blurAmount = 0.0;
  float waterTintMix = 0.0;

  // -------------------------------------------------------------------------
  // 1. Water -> Air exit: draining water sheet & refractive lens droplets
  // -------------------------------------------------------------------------
  if (sheet > 0.001) {
    // Organic wavy top edge of the water curtain sliding downward from top (1) to bottom (0).
    float edgeWave =
      sin(vUV.x * 11.0 + seed * 1.9 + timeS * 1.8) * 0.036 +
      sin(vUV.x * 23.0 - seed * 2.7 + timeS * 2.6) * 0.016;
    float curtainTopY = mix(1.18, -0.18, sheetProgress) + edgeWave;

    // 1 below the receding top edge (still covered by draining film), 0 above (cleared glass).
    float belowCurtain = 1.0 - smoothstep(curtainTopY - 0.09, curtainTopY + 0.035, vUV.y);
    // Thicker refractive meniscus lip right where the sheet peels down off the glass.
    float lipDist = abs(vUV.y - curtainTopY);
    float curtainLip = (1.0 - smoothstep(0.0, 0.068, lipDist)) * sheet;

    float filmMask = belowCurtain * sheet;
    float rippleX = sin(vUV.y * 28.0 + vUV.x * 14.0 + timeS * 4.2 + seed) * 0.0055;
    float rippleY = cos(vUV.x * 19.0 - vUV.y * 22.0 + timeS * 3.5) * 0.0075;

    refractOffset += vec2(rippleX, rippleY - 0.011) * filmMask;
    refractOffset += vec2(edgeWave * 0.16, -0.022) * curtainLip;
    blurAmount += filmMask * 0.72 + curtainLip * 0.35;
    specMask += curtainLip * 0.42;
    waterTintMix += filmMask * 0.12 + curtainLip * 0.14;
  }

  if (droplets > 0.001) {
    float dropWet = clamp(droplets * peripheryWeight, 0.0, 1.0);

    // Layer 1: Primary heavy sliding droplets + trailing rivulets (all quality tiers).
    vec3 l1 = dropletLayer(
      p,
      vec2(5.2, 2.9),
      dripOffset,
      dropWet,
      seed,
      0.68,
      0.62,
      detailTier >= 0.5 ? 0.85 : 0.35
    );

    vec2 totalNorm = l1.xy * 0.028;
    float totalMask = l1.z;

    // Layer 2: Medium slower clinging droplets (Medium & High).
    if (detailTier >= 0.5) {
      vec3 l2 = dropletLayer(
        p + vec2(0.17, -0.11),
        vec2(9.8, 5.8),
        dripOffset * 0.34,
        dropWet * 0.94,
        seed + 13.0,
        0.32,
        0.38,
        0.32
      );
      totalNorm += l2.xy * 0.019;
      totalMask = max(totalMask, l2.z * 0.86);
    }

    // Layer 3: Fine clinging condensation micro-beads (High only, dries faster).
    if (detailTier >= 1.5) {
      float fineWet = smoothstep(0.16, 0.95, dropWet);
      if (fineWet > 0.001) {
        vec3 l3 = dropletLayer(
          p + vec2(-0.23, 0.19),
          vec2(17.5, 11.2),
          dripOffset * 0.09,
          fineWet,
          seed + 29.0,
          0.12,
          0.18,
          0.0
        );
        totalNorm += l3.xy * 0.011;
        totalMask = max(totalMask, l3.z * 0.62);
      }
    }

    // Refract background through convex droplets (inverted normal bends light inward).
    refractOffset -= totalNorm * (0.45 + 0.55 * droplets);

    // Optical glass-bead rim lighting: subtle dark upper internal edge, bright lower sky glint.
    float normLen = clamp(length(totalNorm) * 42.0, 0.0, 1.0);
    float lowerCatch = clamp(-totalNorm.y * 55.0 + totalNorm.x * 18.0, 0.0, 1.0);
    float upperRim = clamp(totalNorm.y * 48.0, 0.0, 1.0);
    specMask += lowerCatch * totalMask * 0.68 * droplets;
    rimDark += upperRim * totalMask * 0.22 * droplets;
    blurAmount += totalMask * 0.24 * droplets + normLen * 0.12 * droplets;
  }

  // -------------------------------------------------------------------------
  // 2. Composite refracted scene + optional lightweight wet-film softening
  // -------------------------------------------------------------------------
  vec2 sampleUV = clamp(vUV + refractOffset, vec2(0.001), vec2(0.999));
  vec3 col = texture2D(textureSampler, sampleUV).rgb;

  // Lightweight 4-tap softening only on Medium/High and only where water film is present.
  float clampedBlur = clamp(blurAmount, 0.0, 1.0);
  if (detailTier >= 0.5 && clampedBlur > 0.02) {
    float px = (detailTier >= 1.5 ? 2.6 : 1.9) * clampedBlur * invH;
    vec2 offX = vec2(px / max(aspect, 0.5), 0.0);
    vec2 offY = vec2(0.0, px);
    vec3 soft =
      0.25 * texture2D(textureSampler, clamp(sampleUV + offX, vec2(0.001), vec2(0.999))).rgb +
      0.25 * texture2D(textureSampler, clamp(sampleUV - offX, vec2(0.001), vec2(0.999))).rgb +
      0.25 * texture2D(textureSampler, clamp(sampleUV + offY, vec2(0.001), vec2(0.999))).rgb +
      0.25 * texture2D(textureSampler, clamp(sampleUV - offY, vec2(0.001), vec2(0.999))).rgb;
    col = mix(col, soft, clampedBlur * 0.52);
  }

  // Subtle North Atlantic water-film tint & lighting-scaled droplet rim/specular.
  col = mix(col, uWaterTint * 1.15, clamp(waterTintMix, 0.0, 0.32));
  col *= 1.0 - clamp(rimDark, 0.0, 0.24);

  // Specular highlights scale gracefully across day, overcast, sunset and night presets.
  float specGain = 0.08 + 0.34 * clamp(lightInt, 0.0, 1.2);
  vec3 highlightCol = mix(uWaterTint * 1.85 + vec3(0.22, 0.28, 0.32), uSunColor, 0.45);
  col += highlightCol * clamp(specMask, 0.0, 0.9) * specGain;

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

let shaderRegistered = false;
function registerShader(): void {
  if (shaderRegistered) return;
  Effect.ShadersStore[`${SHADER_NAME}FragmentShader`] = FRAGMENT_SHADER;
  shaderRegistered = true;
}

/**
 * Manages the UBOAT-style camera lens water exit GPU PostProcess across all gameplay
 * cameras (orbit, chase, freeRoam, bridge, periscope, deckGun).
 *
 * - Attaches strictly when exit wetness is active (`state.active`), detaching completely
 *   when dry so steady-state surface or deep play incurs zero extra GPU cost.
 * - Always inserts before `PeriscopeOpticsPass` (and right after `UnderwaterAtmospherePass`
 *   when present) so periscope droplets stay framed inside the circular optical eyepiece.
 * - Zero per-frame allocations.
 */
export class CameraWetnessPass implements Disposable {
  readonly #isHeadless: boolean;
  readonly #wetParams = new Vector4();
  readonly #viewParams = new Vector4(16 / 9, 0, 1, 1 / 720);
  readonly #sunColor = new Color3(0.85, 0.9, 0.95);
  readonly #waterTint = new Color3(0.08, 0.16, 0.18);

  #camera: Camera | null = null;
  #postProcess: PostProcess | null = null;
  #attached = false;
  #seed = 1;
  #detailTier: 0 | 1 | 2 = 1;
  #lightIntensity = 1;
  #disposed = false;

  constructor(isHeadless: boolean, profile?: QualityProfile, lighting?: LightingConfig) {
    this.#isHeadless = isHeadless;
    if (profile) this.#detailTier = profile.cameraWetnessTier;
    if (lighting) this.applyLighting(lighting);
  }

  /** True when the GPU PostProcess is currently attached to the active camera. */
  get attached(): boolean {
    return this.#attached;
  }

  /** Active shader detail tier (0 = low, 1 = medium, 2 = high). */
  get detailTier(): 0 | 1 | 2 {
    return this.#detailTier;
  }

  /** Updates quality tier live without recreating the shader. */
  setQuality(profile: QualityProfile): void {
    if (this.#disposed) return;
    this.#detailTier = profile.cameraWetnessTier;
  }

  /** Syncs droplet specular and water-sheet tint to the active lighting preset. */
  applyLighting(lighting: LightingConfig): void {
    if (this.#disposed) return;
    this.#sunColor.copyFrom(lighting.sunColor);
    this.#waterTint.copyFrom(lighting.underwaterFog);
    this.#lightIntensity = Math.max(
      0.12,
      lighting.sunIntensity * 0.55 + lighting.skyLightIntensity * 0.65,
    );
  }

  /**
   * Synchronizes attachment and per-frame shader uniforms. Allocation-free.
   *
   * `insertIndex` places the pass right after `UnderwaterAtmospherePass` (when attached)
   * and always before `PeriscopeOpticsPass` at the end of the camera's post-process chain.
   */
  update(camera: Camera | null, state: CameraWetnessState, timeS: number, insertIndex = 0): void {
    if (this.#disposed || this.#isHeadless || !camera) return;

    if (camera !== this.#camera) {
      this.#detach();
      this.#camera = camera;
    }

    if (!state.active) {
      this.#detach();
      return;
    }

    this.#attach(camera, insertIndex);

    const engine = camera.getEngine();
    const rw = Math.max(1, engine.getRenderWidth());
    const rh = Math.max(1, engine.getRenderHeight());
    const aspect = rw / rh;

    this.#wetParams.set(state.droplets, state.sheet, state.sheetProgress, state.dripOffset);
    this.#seed = state.seed;
    this.#viewParams.set(aspect, timeS, this.#lightIntensity, 1 / rh);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#detach();
    this.#postProcess?.dispose();
    this.#postProcess = null;
    this.#camera = null;
  }

  #attach(camera: Camera, insertIndex: number): void {
    if (this.#attached && this.#camera === camera) return;
    if (!this.#postProcess) {
      registerShader();
      const pp = new PostProcess(
        'cameraWetnessPass',
        SHADER_NAME,
        ['uWetParams', 'uLensParams', 'uViewParams', 'uSunColor', 'uWaterTint'],
        null,
        1.0,
        camera,
        Constants.TEXTURE_BILINEAR_SAMPLINGMODE,
        camera.getEngine(),
        true,
      );
      pp.onApplyObservable.add((effect) => {
        effect.setVector4('uWetParams', this.#wetParams);
        effect.setFloat2('uLensParams', this.#seed, this.#detailTier);
        effect.setVector4('uViewParams', this.#viewParams);
        effect.setColor3('uSunColor', this.#sunColor);
        effect.setColor3('uWaterTint', this.#waterTint);
      });
      this.#postProcess = pp;
      // Constructor appends to the camera's chain; re-insert at `insertIndex` so we stay
      // right after `UnderwaterAtmospherePass` and strictly before `PeriscopeOpticsPass`.
      camera.detachPostProcess(pp);
    }
    camera.attachPostProcess(this.#postProcess, insertIndex);
    this.#attached = true;
  }

  #detach(): void {
    if (this.#postProcess && this.#attached && this.#camera) {
      this.#camera.detachPostProcess(this.#postProcess);
      this.#attached = false;
    }
  }
}
