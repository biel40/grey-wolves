import type { Camera } from '@babylonjs/core/Cameras/camera';
import { Constants } from '@babylonjs/core/Engines/constants';
import { Effect } from '@babylonjs/core/Materials/effect';
import { PostProcess } from '@babylonjs/core/PostProcesses/postProcess';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3, Vector4 } from '@babylonjs/core/Maths/math.vector';
import type { Disposable } from '../core/lifecycle.ts';
import type { LightingConfig } from './lighting.ts';
import { getOceanOpticalQualityFlags, type OceanOpticalConfig } from './oceanOptics.ts';
import { buildWaveHeightGlsl } from './oceanOpticsGlsl.ts';
import type { OceanOpticsUniforms } from './underwaterOpticsPlugin.ts';

const SHADER_NAME = 'greyWolvesUnderwaterAtmosphere';
const ATTACH_DEPTH_M = -2.2;
const DETACH_DEPTH_M = -3.8;

const RIGHT_LOCAL = new Vector3(1, 0, 0);
const UP_LOCAL = new Vector3(0, 1, 0);
const FWD_LOCAL = new Vector3(0, 0, 1);

/**
 * Lightweight single-pass screen-space underwater atmosphere shader:
 * 1. Continuous wave-coupled air/water meniscus line when the camera straddles the surface
 *    (eliminates near-plane popping and renders an authentic split air/water boundary).
 * 2. Analytical underwater solar shafts (god rays) on Medium/High quality driven by live
 *    sun direction, depth, water turbidity and ocean wave motion — strictly confined to
 *    underwater pixels and never a flat uniform tint or artificial blur.
 */
const FRAGMENT_SHADER = /* glsl */ `
precision highp float;

varying vec2 vUV;
uniform sampler2D textureSampler;

uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamForward;
uniform vec4 uProjParams; // (tanHalfFovY, aspect, nearZ, camDepthM)
uniform vec4 uRayParams;  // (timeS, sunRayIntensity, turbidity, sunIntensity)
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uWaterTint;
uniform vec4 uBlastParams; // (distortion, turbidity, centerUvX, centerUvY)

// Exact analytical wave height derived from DEFAULT_WAVE_COMPONENTS so the meniscus tracks
// the actual displaced ocean mesh.
${buildWaveHeightGlsl('passWaveY')}

float shaftField(vec2 p, float t) {
  float a = sin(dot(p, vec2(0.18, 0.11)) + t * 0.55) * 0.5 + 0.5;
  float b = sin(dot(p, vec2(-0.14, 0.23)) - t * 0.42) * 0.5 + 0.5;
  float c = sin(dot(p, vec2(0.31, -0.19)) + t * 0.72) * 0.5 + 0.5;
  return pow(clamp(a * 0.46 + b * 0.36 + c * 0.28, 0.0, 1.0), 3.2);
}

void main(void) {
  vec2 ndc = vUV * 2.0 - 1.0;
  float tanHalf = uProjParams.x;
  float aspect = uProjParams.y;
  float nearZ = uProjParams.z;
  float camDepthM = uProjParams.w;
  float t = uRayParams.x;
  float rayIntensity = uRayParams.y;
  float turbidity = uRayParams.z;
  float sunInt = uRayParams.w;

  vec3 rayOffset = uCamRight * (ndc.x * aspect * tanHalf) + uCamUp * (ndc.y * tanHalf);
  vec3 rayDir = normalize(uCamForward + rayOffset);

  // World position where this pixel's ray intersects the camera near plane.
  vec3 nearPos = uCamPos + (uCamForward + rayOffset) * nearZ;
  float waveAtNear = passWaveY(nearPos.xz, t);
  float signedH = nearPos.y - waveAtNear; // > 0 in air, < 0 underwater

  // Subtle refractive meniscus distortion strictly inside the narrow wave-crossing band (~5 cm).
  float straddleZone = 1.0 - smoothstep(0.65, 1.85, abs(camDepthM));
  float meniscusDist = abs(signedH);
  float meniscusBand = (1.0 - smoothstep(0.0, 0.055, meniscusDist)) * straddleZone;

  vec2 sampleUV = vUV;
  if (meniscusBand > 0.001) {
    float ripple = sin(vUV.x * 28.0 + t * 2.4) * 0.0022;
    sampleUV = clamp(vUV + vec2(ripple * meniscusBand, -meniscusBand * 0.006), vec2(0.001), vec2(0.999));
  }
  // World-anchored localized underwater pressure-wave distortion & turbulent cloud refraction.
  float blastDist = uBlastParams.x;
  float blastTurb = uBlastParams.y;
  vec2 blastUV = uBlastParams.zw;
  if ((blastDist > 0.004 || blastTurb > 0.006) && signedH < 0.0) {
    vec2 fromBlast = vUV - blastUV;
    vec2 aspectCorrected = vec2(fromBlast.x * aspect, fromBlast.y);
    float rad = length(aspectCorrected);
    vec2 radialDir = fromBlast / max(length(fromBlast), 0.001);
    // Expanding localized acoustic pressure ring radiating from the 3D detonation screen position.
    float ringWave = sin(rad * 24.0 - t * 21.0) * exp(-rad * 2.1);
    float secondWave = sin(rad * 42.0 - t * 31.0) * exp(-rad * 3.4) * 0.45;
    // Swirling localized hydrodynamic turbulence shimmer when camera sits inside the blast cloud.
    float swirlX = sin(vUV.y * 19.0 + t * 4.2) * cos(vUV.x * 13.0 - t * 3.1);
    float swirlY = cos(vUV.x * 17.0 + t * 3.8) * sin(vUV.y * 15.0 + t * 2.9);
    vec2 offset =
      radialDir * ((ringWave + secondWave) * 0.0062 * blastDist) +
      vec2(swirlX, swirlY) * (0.0028 * blastTurb);
    sampleUV = clamp(sampleUV + offset, vec2(0.001), vec2(0.999));
  }

  vec3 col = texture2D(textureSampler, sampleUV).rgb;

  // Localized temporary visibility loss inside/near a decaying underwater blast turbidity cloud:
  // subtle aerated teal-cyan swirling suspension & reduced local contrast, never flat opaque tint.
  if (blastTurb > 0.006 && signedH < 0.0) {
    float uwLocal = smoothstep(0.02, -0.05, signedH);
    float cloudNoise =
      0.55 +
      0.25 * sin(vUV.x * 14.0 + t * 1.4 + sin(vUV.y * 9.0 - t * 0.9)) +
      0.2 * cos(vUV.y * 18.0 - t * 1.9 + vUV.x * 7.0);
    float veil = clamp(blastTurb * (0.28 + 0.24 * cloudNoise) * uwLocal, 0.0, 0.46);
    vec3 aeratedTint = mix(uWaterTint * 1.55, vec3(0.24, 0.56, 0.6), 0.34);
    col = mix(col, aeratedTint, veil);
  }

  // Thin natural water-surface meniscus rim where the ocean plane slices the camera lens.
  if (meniscusBand > 0.001) {
    float coreDark = (1.0 - smoothstep(0.0, 0.018, meniscusDist)) * straddleZone;
    float edgeHighlight = smoothstep(0.01, 0.032, meniscusDist) * meniscusBand;
    col = mix(col, uWaterTint * 0.55, coreDark * 0.42);
    col += (uWaterTint * 0.65 + uSunColor * (0.14 * min(1.0, sunInt))) * edgeHighlight * 0.28;
  }

  // Analytical underwater solar shafts (god rays):
  // Only on pixels strictly underwater, fading naturally with depth, turbidity and sun strength.
  float uwMask = smoothstep(0.025, -0.045, signedH);
  if (rayIntensity > 0.001 && uwMask > 0.001 && sunInt > 0.15) {
    float depth = max(0.0, camDepthM);
    float depthFade = smoothstep(0.25, 2.4, depth)
      * exp(-(depth * (0.7 + 0.3 * turbidity)) / 32.0)
      * (1.0 - smoothstep(42.0, 82.0, depth));

    if (depthFade > 0.001) {
      // Refracted solar travel direction inside water (Snell's law n = 1.333).
      float sunElev = clamp(-uSunDir.y, 0.0, 1.0);
      float cosSunW = sqrt(max(0.43, 1.0 - (1.0 - sunElev * sunElev) / 1.777));
      vec3 sunInWater = normalize(vec3(uSunDir.x / 1.333, -cosSunW, uSunDir.z / 1.333));
      vec3 toSun = -sunInWater;

      // Forward-scattering phase centered on the refracted sun cone + gentle upward bias.
      float align = max(dot(rayDir, toSun), 0.0);
      float phase = pow(align, 2.6) * 0.78 + pow(align, 9.0) * 0.55;
      float upBias = smoothstep(-0.35, 0.65, rayDir.y);

      // 4 lightweight analytical distance slices along the underwater view ray (zero ray-marching cost).
      float accum = 0.0;
      float slices[4];
      slices[0] = 6.0;
      slices[1] = 14.0;
      slices[2] = 26.0;
      slices[3] = 42.0;

      vec2 sunShear = sunInWater.xz / max(0.42, -sunInWater.y);
      for (int i = 0; i < 4; i++) {
        float sDist = slices[i];
        vec3 p = uCamPos + rayDir * sDist;
        float pDepth = max(0.0, -p.y);
        if (p.y < 0.2) {
          vec2 projXZ = p.xz - sunShear * pDepth;
          float beam = shaftField(projXZ, t);
          float sliceAtten = exp(-pDepth / 24.0) * exp(-sDist * 0.022 * turbidity);
          accum += beam * sliceAtten;
        }
      }

      float turbVisibility = clamp(turbidity, 0.45, 1.55) * exp(-max(0.0, turbidity - 1.0) * 0.55);
      float sunStrength = smoothstep(0.15, 0.85, sunInt);
      float shaft = accum * 0.25 * phase * upBias * depthFade * turbVisibility * sunStrength * rayIntensity;
      vec3 rayCol = mix(uWaterTint * 2.1, uSunColor * vec3(0.62, 0.92, 0.96), 0.55);
      col += rayCol * min(0.38, shaft);
    }
  }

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
 * Manages the lightweight screen-space waterline meniscus split & analytical underwater
 * sun-ray post-process across all gameplay cameras (orbit, chase, freeRoam, bridge, periscope).
 * Uses depth hysteresis (`ATTACH_DEPTH_M` / `DETACH_DEPTH_M`) to prevent erratic toggling
 * when riding ocean waves, and performs zero per-frame allocations.
 */
export class UnderwaterAtmospherePass implements Disposable {
  readonly #isHeadless: boolean;
  readonly #camPos = new Vector3();
  readonly #camRight = new Vector3(1, 0, 0);
  readonly #camUp = new Vector3(0, 1, 0);
  readonly #camForward = new Vector3(0, 0, 1);
  readonly #projParams = new Vector4();
  readonly #rayParams = new Vector4();
  readonly #blastParams = new Vector4(0, 0, 0.5, 0.5);
  readonly #sunDir = new Vector3(0, -1, 0);
  readonly #sunColor = new Color3(1, 1, 1);
  readonly #waterTint = new Color3(0.05, 0.13, 0.15);

  #camera: Camera | null = null;
  #postProcess: PostProcess | null = null;
  #attached = false;
  #shouldRun = false;
  #sunRayIntensity = 0;
  #turbidity = 1;
  #sunIntensity = 1;
  #disposed = false;

  constructor(isHeadless: boolean) {
    this.#isHeadless = isHeadless;
  }

  /** True when the GPU PostProcess is currently attached to the active camera. */
  get attached(): boolean {
    return this.#attached;
  }

  /** Updates optical & lighting parameters from shared `OceanOpticsUniforms`. Allocation-free. */
  syncFromOptics(
    optics: OceanOpticsUniforms,
    lighting: LightingConfig,
    config: OceanOpticalConfig,
  ): void {
    const flags = getOceanOpticalQualityFlags(config.waterQualityPreset);
    this.#sunRayIntensity = flags.sunRaysEnabled ? config.sunRayIntensity : 0;
    this.#turbidity = config.waterTurbidity;
    this.#sunIntensity = lighting.sunIntensity;
    this.#sunDir.copyFrom(optics.sunDir);
    this.#sunColor.copyFrom(optics.sunColor);
    this.#waterTint.copyFrom(lighting.underwaterFog);
  }

  /** Updates camera binding, hysteresis activation and per-frame shader uniforms. Allocation-free. */
  update(
    camera: Camera | null,
    cameraDepthM: number,
    timeS: number,
    suppressForPeriscope = false,
    blastDistortion = 0,
    blastTurbidity = 0,
    blastCenterU = 0.5,
    blastCenterV = 0.5,
  ): void {
    if (this.#disposed || this.#isHeadless || !camera) return;
    this.#blastParams.set(
      Math.min(1, Math.max(0, blastDistortion)),
      Math.min(1, Math.max(0, blastTurbidity)),
      Math.min(1.25, Math.max(-0.25, blastCenterU)),
      Math.min(1.25, Math.max(-0.25, blastCenterV)),
    );

    if (suppressForPeriscope && cameraDepthM < 0) {
      this.#shouldRun = false;
    } else if (!this.#shouldRun && cameraDepthM >= ATTACH_DEPTH_M) {
      this.#shouldRun = true;
    } else if (this.#shouldRun && cameraDepthM <= DETACH_DEPTH_M) {
      this.#shouldRun = false;
    }

    if (camera !== this.#camera) {
      this.#detach();
      this.#camera = camera;
    }

    if (!this.#shouldRun) {
      this.#detach();
      return;
    }

    this.#attach(camera);

    const engine = camera.getEngine();
    const rw = Math.max(1, engine.getRenderWidth());
    const rh = Math.max(1, engine.getRenderHeight());
    const aspect = rw / rh;

    this.#camPos.copyFrom(camera.globalPosition);
    camera.getDirectionToRef(RIGHT_LOCAL, this.#camRight);
    camera.getDirectionToRef(UP_LOCAL, this.#camUp);
    camera.getDirectionToRef(FWD_LOCAL, this.#camForward);
    this.#camRight.normalize();
    this.#camUp.normalize();
    this.#camForward.normalize();

    this.#projParams.set(
      Math.tan(camera.fov * 0.5),
      aspect,
      Math.max(0.05, camera.minZ),
      cameraDepthM,
    );
    this.#rayParams.set(timeS, this.#sunRayIntensity, this.#turbidity, this.#sunIntensity);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#detach();
    this.#postProcess?.dispose();
    this.#postProcess = null;
    this.#camera = null;
  }

  #attach(camera: Camera): void {
    if (this.#attached && this.#camera === camera) return;
    if (!this.#postProcess) {
      registerShader();
      const pp = new PostProcess(
        'underwaterAtmospherePass',
        SHADER_NAME,
        [
          'uCamPos',
          'uCamRight',
          'uCamUp',
          'uCamForward',
          'uProjParams',
          'uRayParams',
          'uSunDir',
          'uSunColor',
          'uWaterTint',
          'uBlastParams',
        ],
        null,
        1.0,
        null,
        Constants.TEXTURE_BILINEAR_SAMPLINGMODE,
        camera.getEngine(),
        false,
      );
      pp.onApplyObservable.add((effect) => {
        effect.setVector3('uCamPos', this.#camPos);
        effect.setVector3('uCamRight', this.#camRight);
        effect.setVector3('uCamUp', this.#camUp);
        effect.setVector3('uCamForward', this.#camForward);
        effect.setVector4('uProjParams', this.#projParams);
        effect.setVector4('uRayParams', this.#rayParams);
        effect.setVector3('uSunDir', this.#sunDir);
        effect.setColor3('uSunColor', this.#sunColor);
        effect.setColor3('uWaterTint', this.#waterTint);
        effect.setVector4('uBlastParams', this.#blastParams);
      });
      this.#postProcess = pp;
    }
    // A compiling final pass would redirect the scene into a texture without drawing it back.
    if (!this.#postProcess.isReady()) return;
    camera.attachPostProcess(this.#postProcess, 0);
    this.#attached = true;
  }

  #detach(): void {
    if (this.#postProcess && this.#attached && this.#camera) {
      this.#camera.detachPostProcess(this.#postProcess);
      this.#attached = false;
    }
  }
}
