import type { Camera } from '@babylonjs/core/Cameras/camera';
import { Constants } from '@babylonjs/core/Engines/constants';
import { Effect } from '@babylonjs/core/Materials/effect';
import { PostProcess } from '@babylonjs/core/PostProcesses/postProcess';
import type { Disposable } from '../core/lifecycle.ts';
import {
  computePeriscopeAperture,
  resolvePeriscopeOpticalQuality,
  SHARED_PERISCOPE_CONFIG,
  type PeriscopeConfigStore,
  type PeriscopeOpticalConfig,
  type PeriscopeOpticalQualitySettings,
} from '../core/periscopeConfig.ts';
import { DEFAULT_GRAPHICS_QUALITY, type GraphicsQuality } from '../core/visualSettings.ts';

const SHADER_NAME = 'greyWolvesPeriscopeOptics';

/**
 * Single-pass WWII naval periscope optical post-process shader:
 * - Subtle radial barrel distortion (zero distortion at center, authentic curvature at edges)
 * - Sharp central imagery with restrained peripheral focus softening & ultra-subtle rim dispersion (high)
 * - Cold North Atlantic grey-blue optical glass color grading
 * - Natural smooth peripheral vignetting and exit-pupil falloff into deep black
 */
const FRAGMENT_SHADER = /* glsl */ `
precision highp float;

varying vec2 vUV;
uniform sampler2D textureSampler;

uniform vec2 uResolution;
uniform vec2 uCenter;
uniform float uRadiusNormY;
uniform float uBarrel;
uniform vec3 uVignetteParams;    // (start, end, strength)
uniform vec4 uGradingParams;     // (contrast, saturation, exposure, edgeFeather)
uniform vec3 uGlassTint;
uniform vec2 uPeripheralParams;  // (edgeSoftness, chromaticFringe)
uniform vec2 uOpticalShock;      // (shockAmplitude 0..1, phaseTimeS)

void main(void) {
  vec2 res = max(uResolution, vec2(1.0));
  vec2 aspectScale = vec2(res.x / res.y, 1.0);
  float rad = max(0.001, uRadiusNormY);

  // Aperture-normalized coordinates where length(p) == 1.0 at the circular optical rim.
  vec2 p = ((vUV - uCenter) * aspectScale) / rad;
  float r2 = dot(p, p);
  float r = sqrt(r2);

  // Fast early-out in the deep black surround outside the optical exit pupil.
  if (r > 1.025) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  // Subtle barrel distortion preserving center scale and crisp target silhouettes.
  float k = uBarrel;
  vec2 pDist = p * (1.0 + k * r2) / (1.0 + k * 0.72);
  vec2 sampleUV = clamp(uCenter + (pDist * rad) / aspectScale, vec2(0.001), vec2(0.999));

  // Transient optical prism vibration during nearby underwater detonations.
  float shockAmp = uOpticalShock.x;
  if (shockAmp > 0.004) {
    float ph = uOpticalShock.y;
    vec2 jitter = vec2(
      sin(ph * 54.0 + vUV.y * 8.0) * 0.0022,
      cos(ph * 47.0 + vUV.x * 6.0) * 0.002
    ) * shockAmp;
    sampleUV = clamp(sampleUV + jitter, vec2(0.001), vec2(0.999));
  }

  // Central ~60% of the field is sampled with a single sharp tap; only the outer optical rim
  // receives restrained peripheral focus falloff and ultra-subtle lateral dispersion.
  float edgeMask = smoothstep(0.6, 1.0, r);
  float shockSoft = shockAmp * 0.0018;
  vec3 col;
  if ((uPeripheralParams.x > 0.00001 && edgeMask > 0.001) || shockSoft > 0.00015) {
    float blur = uPeripheralParams.x * edgeMask + shockSoft;
    vec2 radialDir = r > 0.0001 ? (p / r) / aspectScale : vec2(0.0);
    float fringe = uPeripheralParams.y * edgeMask + shockAmp * 0.0011;

    vec2 uvR = clamp(sampleUV + radialDir * fringe, vec2(0.001), vec2(0.999));
    vec2 uvB = clamp(sampleUV - radialDir * fringe, vec2(0.001), vec2(0.999));

    vec3 centerTap = vec3(
      texture2D(textureSampler, uvR).r,
      texture2D(textureSampler, sampleUV).g,
      texture2D(textureSampler, uvB).b
    );

    vec2 offX = vec2(blur / aspectScale.x, 0.0);
    vec2 offY = vec2(0.0, blur);
    vec3 softTap =
      0.25 * texture2D(textureSampler, clamp(sampleUV + offX, vec2(0.001), vec2(0.999))).rgb +
      0.25 * texture2D(textureSampler, clamp(sampleUV - offX, vec2(0.001), vec2(0.999))).rgb +
      0.25 * texture2D(textureSampler, clamp(sampleUV + offY, vec2(0.001), vec2(0.999))).rgb +
      0.25 * texture2D(textureSampler, clamp(sampleUV - offY, vec2(0.001), vec2(0.999))).rgb;

    col = mix(centerTap, softTap, clamp(edgeMask * 0.42 + shockAmp * 0.34, 0.0, 0.65));
  } else {
    col = texture2D(textureSampler, sampleUV).rgb;
  }

  // Cold North Atlantic optical glass grading: restrained contrast, muted saturation, crisp silhouettes.
  col *= uGradingParams.z;
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(luma), col, uGradingParams.y);
  col = (col - 0.48) * uGradingParams.x + 0.48;
  col *= uGlassTint;

  // Smooth natural peripheral optical light falloff + soft exit-pupil aperture feathering.
  float vig = smoothstep(uVignetteParams.x, uVignetteParams.y, r);
  float falloff = 1.0 - vig * vig * uVignetteParams.z;
  float feather = max(0.005, uGradingParams.w);
  float rimMask = 1.0 - smoothstep(1.0 - feather, 1.008, r);
  col *= falloff * rimMask;

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

let shaderRegistered = false;
function registerShader(): void {
  if (shaderRegistered) return;
  Effect.ShadersStore[`${SHADER_NAME}FragmentShader`] = FRAGMENT_SHADER;
  shaderRegistered = true;
}

export interface PeriscopeOpticsPassOptions {
  readonly quality?: GraphicsQuality;
  readonly configStore?: PeriscopeConfigStore;
  readonly bottomInsetPx?: number;
}

/**
 * Shared WebGL optical rendering pass for both the cinematic menu periscope and the
 * playable in-game periscope.
 *
 * Strictly decoupled from camera controllers, menu phases and gameplay state: callers
 * simply toggle `setActive(true/false)` and optionally update `setBottomInsetPx(px)`.
 * Detaching on deactivation guarantees zero leakage into bridge, orbit, chase or Free Roam.
 */
export class PeriscopeOpticsPass implements Disposable {
  readonly #camera: Camera;
  readonly #configStore: PeriscopeConfigStore;
  readonly #isHeadless: boolean;
  readonly #unsubscribe: () => void;
  #config: PeriscopeOpticalConfig;
  #quality: GraphicsQuality;
  #qualitySettings: PeriscopeOpticalQualitySettings;
  #bottomInsetPx: number;
  #opticalShock = 0;
  #opticalShockTimeS = 0;
  #active = false;
  #postProcess: PostProcess | null = null;
  #attached = false;
  #disposed = false;

  constructor(camera: Camera, options: PeriscopeOpticsPassOptions = {}) {
    this.#camera = camera;
    this.#configStore = options.configStore ?? SHARED_PERISCOPE_CONFIG;
    this.#config = this.#configStore.value;
    this.#quality = options.quality ?? DEFAULT_GRAPHICS_QUALITY;
    this.#qualitySettings = resolvePeriscopeOpticalQuality(this.#quality, this.#config);
    this.#bottomInsetPx = options.bottomInsetPx ?? 0;
    this.#isHeadless = !camera.getEngine().getRenderingCanvas();
    this.#unsubscribe = this.#configStore.subscribe(this.#onConfigChange);
  }

  get active(): boolean {
    return this.#active;
  }

  /** True when the GPU PostProcess is currently attached to the camera. */
  get attached(): boolean {
    return this.#attached;
  }

  get config(): PeriscopeOpticalConfig {
    return this.#config;
  }

  get quality(): GraphicsQuality {
    return this.#quality;
  }

  /** Enables or disables optical rendering on the bound camera without leaking to other views. */
  setActive(active: boolean): void {
    if (this.#disposed) return;
    const pending = active && this.#postProcess && !this.#attached;
    if (this.#active === active && !pending) return;
    this.#active = active;
    this.#syncAttachment();
  }

  /** Updates graphics quality live (disposes the GPU pass on `low`, restores on `medium`/`high`). */
  setQuality(quality: GraphicsQuality): void {
    if (this.#disposed || this.#quality === quality) return;
    this.#quality = quality;
    this.#qualitySettings = resolvePeriscopeOpticalQuality(quality, this.#config);
    this.#syncAttachment();
  }

  /** Updates the unobstructed bottom inset (CSS px, e.g. gameplay command strip height). */
  setBottomInsetPx(insetPx: number): void {
    if (this.#disposed) return;
    this.#bottomInsetPx = Math.max(0, Number.isFinite(insetPx) ? insetPx : 0);
  }

  /** Updates transient optical blast vibration in [0, 1] and phase clock (allocation-free). */
  setOpticalShock(level: number, timeS: number): void {
    if (this.#disposed) return;
    this.#opticalShock = Math.min(1, Math.max(0, Number.isFinite(level) ? level : 0));
    this.#opticalShockTimeS = Number.isFinite(timeS) ? timeS : 0;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#unsubscribe();
    this.#destroyPostProcess();
  }

  readonly #onConfigChange = (next: PeriscopeOpticalConfig): void => {
    if (this.#disposed) return;
    this.#config = next;
    this.#qualitySettings = resolvePeriscopeOpticalQuality(this.#quality, next);
    this.#syncAttachment();
  };

  #syncAttachment(): void {
    const shouldAttach =
      !this.#disposed && this.#active && !this.#isHeadless && this.#qualitySettings.usePostProcess;

    if (!shouldAttach) {
      if (this.#postProcess && this.#attached) {
        this.#camera.detachPostProcess(this.#postProcess);
        this.#attached = false;
      }
      if (!this.#qualitySettings.usePostProcess) {
        this.#destroyPostProcess();
      }
      return;
    }

    if (!this.#postProcess) {
      this.#createPostProcess();
    }
    if (!this.#attached && this.#postProcess?.isReady()) {
      this.#camera.attachPostProcess(this.#postProcess);
      this.#attached = true;
    }
  }

  #createPostProcess(): void {
    registerShader();
    const pp = new PostProcess(
      'periscopeOpticsPass',
      SHADER_NAME,
      [
        'uResolution',
        'uCenter',
        'uRadiusNormY',
        'uBarrel',
        'uVignetteParams',
        'uGradingParams',
        'uGlassTint',
        'uPeripheralParams',
        'uOpticalShock',
      ],
      null,
      1.0,
      null,
      Constants.TEXTURE_BILINEAR_SAMPLINGMODE,
      this.#camera.getEngine(),
      false,
    );
    pp.onApply = this.#applyUniforms;
    this.#postProcess = pp;
  }

  #destroyPostProcess(): void {
    if (!this.#postProcess) return;
    if (this.#attached) {
      this.#camera.detachPostProcess(this.#postProcess);
      this.#attached = false;
    }
    this.#postProcess.dispose(this.#camera);
    this.#postProcess = null;
  }

  /** Allocation-free per-frame uniform upload synced with the shared aperture layout math. */
  readonly #applyUniforms = (effect: Effect): void => {
    const engine = this.#camera.getEngine();
    const renderW = engine.getRenderWidth() || 1280;
    const renderH = engine.getRenderHeight() || 720;
    const canvas = engine.getRenderingCanvas();
    const cssW = canvas?.clientWidth || renderW;
    const cssH = canvas?.clientHeight || renderH;

    const layout = computePeriscopeAperture(cssW, cssH, this.#config, this.#bottomInsetPx);
    const o = this.#config.optics;
    const q = this.#qualitySettings;

    effect.setFloat2('uResolution', renderW, renderH);
    effect.setFloat2('uCenter', layout.centerNormX, layout.centerNormYGl);
    effect.setFloat('uRadiusNormY', layout.radiusNormY);
    effect.setFloat('uBarrel', q.barrelDistortion);
    effect.setFloat3('uVignetteParams', o.vignetteStart, o.vignetteEnd, o.vignetteStrength);
    effect.setFloat4(
      'uGradingParams',
      o.contrast,
      o.saturation,
      o.exposure,
      this.#config.aperture.edgeFeatherFraction,
    );
    effect.setFloat3('uGlassTint', o.glassTint[0], o.glassTint[1], o.glassTint[2]);
    effect.setFloat2('uPeripheralParams', q.edgeSoftness, q.chromaticFringe);
    effect.setFloat2('uOpticalShock', this.#opticalShock, this.#opticalShockTimeS);
  };
}
