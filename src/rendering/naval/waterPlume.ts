import { Effect } from '@babylonjs/core/Materials/effect';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
// Side effect: registers thin-instance support on Mesh (tree-shaken Babylon ships stubs).
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Meshes/thinInstanceMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { LightingConfig } from '../lighting.ts';
import { NAVAL_FX_CONFIG } from './navalFxConfig.ts';

const SHADER = 'greyWolvesWaterPlume';
const RINGS = 36;
const SEGMENTS = 32;

/**
 * Shell archetypes rendered through the single GPU thin-instanced lathe:
 * - 0: Dense, opaque main vertical water column with sculpted cauliflower ridges, crown curl-over and gravity collapse
 * - 1: Wide churning aerated base boil dome rooting the column solidly into the ocean waves
 * - 2: Asymmetric high-velocity branching water jets shooting outward from the main column
 * - 3: Translucent falling outer water curtain & mist veil shedding off the collapsing crown
 * - 4: Expanding radial surface shock-vapor & spray skirt racing across the sea on detonation
 */
export const PLUME_SHELL_CORE = 0;
export const PLUME_SHELL_DOME = 1;
export const PLUME_SHELL_JET = 2;
export const PLUME_SHELL_CURTAIN = 3;
export const PLUME_SHELL_VAPOR = 4;

const NOISE_GLSL = /* glsl */ `
float plumeHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float plumeNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(plumeHash(i), plumeHash(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(plumeHash(i + vec3(0.0, 1.0, 0.0)), plumeHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(plumeHash(i + vec3(0.0, 0.0, 1.0)), plumeHash(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(plumeHash(i + vec3(0.0, 1.0, 1.0)), plumeHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}
`;

/**
 * Procedurally animated 3D naval water plume vertex shader.
 * Each thin instance encodes:
 * - plumeA = (age s, apex m, base radius m, seed)
 * - plumeB = (shell mode 0..3, flash glow, lean x, lean z)
 */
const VERTEX_SHADER = /* glsl */ `
precision highp float;
attribute vec3 position;
attribute vec4 plumeA;
attribute vec4 plumeB;
#ifdef INSTANCES
attribute vec4 world0;
attribute vec4 world1;
attribute vec4 world2;
attribute vec4 world3;
#endif
uniform mat4 world;
uniform mat4 viewProjection;
uniform float uGravity;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vHeightFrac;
varying float vAlpha;
varying float vLump;
varying float vFalling;
varying vec4 vParams;
varying float vFine;
${NOISE_GLSL}
void main(void) {
#ifdef INSTANCES
  mat4 finalWorld = world * mat4(world0, world1, world2, world3);
#else
  mat4 finalWorld = world;
#endif
  float age = plumeA.x;
  float apex = max(plumeA.y, 1.0);
  float baseR = plumeA.z;
  float seed = plumeA.w;
  float shell = plumeB.x;
  float v = position.y;
  vec2 dir = position.xz;

  float isDome = step(0.5, shell) * (1.0 - step(1.5, shell));
  float isJet = step(1.5, shell) * (1.0 - step(2.5, shell));
  float isCurtain = step(2.5, shell) * (1.0 - step(3.5, shell));
  float isVapor = step(3.5, shell);

  // 1 for shell splashes, 0 for torpedo-sized plumes: the detail below is sized for 50 m of water
  // and would leave a shell column looking like a solid block. Domes and jets are part-height.
  float columnApex = apex / mix(mix(1.0, 0.24, isDome), 0.62, isJet);
  vFine = 1.0 - smoothstep(30.0, 46.0, columnApex);

  float g = uGravity;
  float v0 = sqrt(2.0 * g * apex);

  // Irregular multi-lobe radial asymmetry + fluted spires so no two plumes look cylindrical or identical.
  float azim = atan(dir.y, dir.x);
  float lobeShape =
    1.0 +
    sin(azim * 2.0 + seed * 1.73) * 0.16 +
    cos(azim * 3.0 - seed * 2.41) * 0.13 +
    sin(azim * 5.0 + seed * 0.89 + v * 2.2) * 0.08;
  float flute = plumeNoise(vec3(dir * 2.6 + seed * 1.9, v * 2.8 + seed * 0.7));
  float launch = mix(0.70, 1.30, flute) * mix(1.0, clamp(lobeShape, 0.72, 1.32), 0.45 * v);
  float ringPow = mix(0.68, 0.82, isJet);
  float ringSpeed = v0 * (0.14 + 0.86 * pow(v, ringPow)) * (1.0 - isCurtain * 0.1) * mix(1.0, launch, v);
  float t = max(age - v * mix(0.08, 0.14, isCurtain), 0.0);
  float y = ringSpeed * t - 0.5 * g * t * t;
  float tPeak = ringSpeed / g;
  float falling = clamp((t - tPeak) / max(tPeak, 0.06), 0.0, 1.0);
  float landed = step(y, 0.0) * step(0.025, t);
  y = max(y, 0.0);

  // Sculpted profile per shell archetype:
  // - Core: thick fluted trunk flaring into a curling cauliflower crown, widening into heavy curtains.
  // - Dome: broad rounded hemispherical surge hugging the sea surface.
  // - Jet: slim tapering ballistic spout arcing outward along (leanX, leanZ).
  // - Curtain: outer mist/rain veil trailing wider as gravity pulls it down.
  // - Vapor: fast expanding radial condensation/spray shock-ring hugging the ocean surface.
  float spread = min(age, 3.8);
  float crown = smoothstep(0.50, 1.0, v);
  float overhang = smoothstep(0.68, 1.0, v) * smoothstep(0.18, 0.85, age / max(tPeak, 0.25));
  float baseFlare = pow(1.0 - v, 2.3);
  float domeArc = sin(clamp(v, 0.0, 1.0) * 3.14159265);

  float rCore = baseR * (0.78 + 0.56 * baseFlare + 0.24 * crown) * (1.0 + 0.11 * spread);
  rCore += crown * baseR * (0.24 + 0.22 * spread) + overhang * baseR * 0.42;
  rCore += falling * baseR * (0.30 + 0.52 * v);

  float rDome = baseR * (0.76 + 1.12 * domeArc) * (0.92 + 0.46 * min(age, 2.5));
  float rJet = baseR * (1.26 - 0.44 * v + 0.48 * falling * v) * (1.0 + 0.20 * spread);

  // Vapor shock skirt: blasts radially outward in 0.04..1.8 s, curling into a low spray wave.
  float vaporLife = 1.95;
  float vaporT = clamp(age / vaporLife, 0.0, 1.0);
  float vaporExpand = 1.0 - exp(-age * 2.75);
  float vaporCurl = sin(v * 3.14159265);
  float rVapor = baseR * (0.85 + 3.45 * vaporExpand * (0.35 + 0.65 * pow(v, 0.65)) + 0.55 * vaporCurl * vaporT);
  float yVapor = apex * (0.18 + 0.82 * vaporCurl) * (0.45 + 0.55 * vaporExpand) * (1.0 - 0.35 * vaporT * vaporT);

  float r = mix(rCore, rDome, isDome);
  r = mix(r, rJet, isJet);
  r *= mix(lobeShape, 0.92 + 0.16 * lobeShape, max(isDome, isVapor));
  r *= 1.0 + isCurtain * (0.18 + 0.26 * v + 0.16 * falling);
  r = mix(r, rVapor, isVapor);

  // Multi-scale cauliflower & vertical-streak volumetric displacement.
  float n1 = plumeNoise(vec3(dir * 2.6 + seed, v * 8.8 - age * 1.15 + seed));
  float n2 = plumeNoise(vec3(dir * 5.8 - seed * 1.3, v * 19.5 + age * 0.72));
  float n3 = plumeNoise(vec3(dir * 11.2 + seed * 0.4, v * 34.0 - age * 1.55));
  float rough = 0.66 + 0.46 * n1 + 0.24 * n2 + 0.12 * n3;
  float domeRough = 0.80 + 0.34 * n1 + 0.16 * n2;
  float vaporRough = 0.82 + 0.28 * n1 + 0.14 * n2;
  r *= mix(mix(rough, domeRough, isDome), vaporRough, isVapor);

  // Crown lip curls slightly downward at the very top so the apex reads heavy, not pointed.
  float crownDroop = overhang * apex * 0.065 * smoothstep(0.84, 1.0, v);
  y = mix(y + (n1 - 0.48) * apex * mix(0.08, 0.04, isDome) * v - crownDroop, yVapor + (n1 - 0.5) * apex * 0.22, isVapor);
  y = max(y, 0.0);
  vLump = clamp(n1 * 0.52 + n2 * 0.33 + n3 * 0.15, 0.0, 1.0);

  // Branching jets curve outward smoothly with travel time; core leans subtly away from hull.
  float leanCurve = isJet > 0.5 ? (y + 1.45 * t * t) : y;
  vec2 leanOff = vec2(plumeB.z, plumeB.w) * leanCurve * (1.0 - isVapor);
  float sinkBase = mix(mix(-1.15, -0.60, isDome), -0.35, isVapor);
  vec3 local = vec3(dir.x * r + leanOff.x, y + sinkBase, dir.y * r + leanOff.y);
  vec4 wp = finalWorld * vec4(local, 1.0);
  vWorldPos = wp.xyz;

  // Perturbed volumetric normal so sculpted cauliflower lumps catch sun & skylight cleanly.
  vec2 tangentDir = vec2(-dir.y, dir.x);
  float bumpShift = (n2 - 0.5) * 0.72;
  float nyBase = mix(0.26 + falling * 0.46 - crown * 0.34 + (n1 - 0.5) * 0.48, 0.72 * (1.0 - v * 0.5), isDome);
  float ny = mix(nyBase, 0.58 + 0.35 * (1.0 - v), isVapor);
  vNormal = normalize(vec3(dir.x + tangentDir.x * bumpShift, ny, dir.y + tangentDir.y * bumpShift));
  vHeightFrac = clamp(y / apex, 0.0, 1.2);
  vFalling = mix(falling, vaporT, isVapor);

  float life = tPeak * 2.0 + mix(1.4, 2.0, isCurtain);
  float drain = clamp((age - life * 0.62) / (life * 0.55), 0.0, 1.0);
  float lip = 1.0 - smoothstep(0.9, 1.0, v);
  float onset = clamp(age / 0.075, 0.0, 1.0);
  float standardAlpha = onset * (1.0 - landed) * lip * (1.0 - falling * mix(0.30, 0.46, isCurtain)) * (1.0 - drain);
  float vaporAlpha = clamp(age / 0.04, 0.0, 1.0) * pow(1.0 - vaporT, 1.45) * (0.25 + 0.75 * sin(v * 3.14159265)) * 0.82;
  vAlpha = mix(standardAlpha, vaporAlpha, isVapor);
  vParams = vec4(age, seed, shell, plumeB.y);
  gl_Position = viewProjection * wp;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision highp float;
uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbient;
uniform vec3 uWaterColor;
uniform vec3 uDeepWaterColor;
uniform vec3 uFlashColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uWaterLevel;
uniform float uCameraUnderwater;
uniform vec3 uUnderwaterFog;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vHeightFrac;
varying float vAlpha;
varying float vLump;
varying float vFalling;
varying vec4 vParams;
varying float vFine;
${NOISE_GLSL}
void main(void) {
  if (vAlpha <= 0.002) discard;
  vec3 toCam = uCameraPos - vWorldPos;
  float dist = length(toCam);
  vec3 V = toCam / max(dist, 0.001);

  float age = vParams.x;
  float seed = vParams.y;
  float shell = vParams.z;
  float isDome = step(0.5, shell) * (1.0 - step(1.5, shell));
  float isJet = step(1.5, shell) * (1.0 - step(2.5, shell));
  float isCurtain = step(2.5, shell) * (1.0 - step(3.5, shell));
  float isVapor = step(3.5, shell);

  // Vertical gravity-streaked density noise + mid-air water-mass fragmentation during collapse:
  // early ascent reads as heavy opaque seawater; apex & falling stages tear into gravity-stretched
  // water filaments and ragged falling sheets (never uniform white smoke).
  float streakY = mix(0.34, 0.10, vFalling);
  float fallShift = age * mix(0.78, -0.52, vFalling);
  float detail = mix(1.0, 3.4, vFine);
  vec3 q = vec3(vWorldPos.x * detail, vWorldPos.y * mix(1.0, 1.9, vFine), vWorldPos.z * detail);
  vec3 sampleP = vec3(q.x * 0.34 + seed, q.y * streakY - fallShift, q.z * 0.34);
  float n1 = plumeNoise(sampleP);
  float n2 = plumeNoise(vec3(q.x * 0.96, q.y * (streakY * 2.5) - fallShift * 1.6, q.z * 0.96 + seed));
  float filament = plumeNoise(vec3(q.x * 1.95 + seed * 0.5, q.y * 0.12 + age * 1.35, q.z * 1.95 - seed));
  float density = mix(n1 * 0.56 + n2 * 0.44, n1 * 0.40 + n2 * 0.32 + filament * 0.28, vFalling * 0.85);

  // Lightweight 3-tap normal perturbation in fragment space (gives dramatic 3D cauliflower depth).
  float eps = 0.24;
  float gx = plumeNoise(sampleP + vec3(eps, 0.0, 0.0)) - n1;
  float gy = plumeNoise(sampleP + vec3(0.0, eps, 0.0)) - n1;
  float gz = plumeNoise(sampleP + vec3(0.0, 0.0, eps)) - n1;
  vec3 N = normalize(vNormal + vec3(gx, gy, gz) * mix(1.35, 0.55, isVapor));
  float facing = abs(dot(N, V));

  // Dense core & base dome hold high solid opacity early so the plume has real physical mass;
  // only the outer curtain, vapor skirt and late-stage falling crown erode into wispy mist.
  float softShell = max(isCurtain, isVapor);
  float edgeMin = mix(0.004, 0.06, softShell);
  float edgeMax = mix(mix(0.16, 0.38, softShell), 0.95, vFine);
  float edge = smoothstep(edgeMin, edgeMax, facing);

  float baseErosion = clamp((age - mix(2.7, 1.0, softShell)) * mix(0.072, 0.12, softShell), 0.0, 0.78);
  float heightErosion = vHeightFrac * mix(0.08, 0.20, isCurtain) + vFalling * mix(0.24, 0.30, isCurtain);
  float erosion = clamp(baseErosion + heightErosion + isJet * 0.05 + isVapor * 0.12, 0.0, 0.88);
  // Small columns are spray, not solid water: torn from the start, more so towards the crown.
  erosion = min(erosion + vFine * (0.30 + 0.22 * vHeightFrac), 0.88);
  float breakup = smoothstep(erosion - 0.06, erosion + mix(0.22, 0.42, vFine), density + (1.0 - softShell) * (0.28 - 0.12 * vFalling));

  float shellOpacity = isVapor > 0.5
    ? 0.52
    : (isCurtain > 0.5 ? 0.58 : (isJet > 0.5 ? 0.95 : (isDome > 0.5 ? 0.98 : 1.0)));
  float alpha = clamp(vAlpha * edge * breakup * shellOpacity * mix(1.55, 1.22, softShell), 0.0, 0.99);
  if (alpha <= 0.004) discard;

  // Submersion fade for the rooted base below the dynamic waterline so submerged vertices never
  // glow like sunlit air foam beneath the waves.
  float underDepth = max(0.0, uWaterLevel - vWorldPos.y);
  float submersion = smoothstep(0.0, 1.35, underDepth);

  // Environmental lighting matched to ocean & sky: heavy seawater green-grey shadows in the
  // dense base/crevices transitioning to crisp aerated sunlit white foam on crests and crown.
  vec3 L = normalize(-uSunDir);
  float NdotL = dot(N, L);
  float wrap = clamp(NdotL * 0.62 + 0.38, 0.0, 1.0);
  float rimLight = pow(clamp(1.0 - facing, 0.0, 1.0), 2.4) * 0.24 * (0.35 + 0.65 * vHeightFrac);
  float back = pow(clamp(dot(-V, L), 0.0, 1.0), 3.6) * 0.42 * (0.35 + 0.65 * vHeightFrac + 0.35 * isVapor);
  float foaminess = clamp(0.32 + 0.44 * vHeightFrac + 0.36 * vLump + 0.26 * softShell + 0.45 * vFine, 0.0, 1.0);
  vec3 albedo = mix(uDeepWaterColor, uWaterColor, foaminess);
  vec3 col = albedo * (uAmbient * 1.06 + uSunColor * (wrap * 0.94 + back + rimLight));

  // Heavy internal self-shadowing gives cauliflower mass & volume from all angles.
  float verticalAO = 0.60 + 0.40 * smoothstep(0.0, 0.46, vHeightFrac);
  float lumpAO = 0.58 + 0.52 * density * (0.50 + 0.50 * vLump);
  col *= verticalAO * lumpAO;

  // Intense blast-core fireball & white-hot detonation flash scattering upward through the water column.
  float baseGlow = (1.0 - smoothstep(0.0, 0.64, vHeightFrac)) * (1.0 - isCurtain * 0.25);
  float flashPow = clamp(vParams.w, 0.0, 1.0);
  float whiteCore = pow(flashPow, 1.8) * (1.0 - smoothstep(0.0, 0.34, vHeightFrac));
  col += uFlashColor * flashPow * baseGlow * 2.55 + vec3(1.0, 0.94, 0.78) * whiteCore * 1.65;

  // Blend vertices below the wave trough smoothly into underwater aerated seawater.
  if (submersion > 0.001) {
    col = mix(col, uUnderwaterFog * 1.15, submersion * 0.78);
    alpha *= 1.0 - submersion * 0.48;
  }

  // Camera-medium aware extinction: underwater camera sees stronger blue-green water attenuation.
  if (uCameraUnderwater > 0.5) {
    float uwAtten = clamp(exp(-dist * 0.032), 0.0, 1.0);
    col = mix(uUnderwaterFog, col * vec3(0.68, 0.90, 0.94), uwAtten);
    alpha *= mix(0.28, 1.0, uwAtten);
  } else {
    float fogArg = dist * uFogDensity;
    col = mix(uFogColor, col, clamp(exp(-(fogArg * fogArg)), 0.0, 1.0));
  }
  gl_FragColor = vec4(col, alpha);
}
`;

function registerShader(): void {
  if (Effect.ShadersStore[`${SHADER}VertexShader`]) return;
  Effect.ShadersStore[`${SHADER}VertexShader`] = VERTEX_SHADER;
  Effect.ShadersStore[`${SHADER}FragmentShader`] = FRAGMENT_SHADER;
}

/**
 * Hybrid volumetric 3D water plumes: one high-detail unit lathe drawn with GPU thin instances
 * (1 draw call for all active explosions: dense opaque core, churning base boil dome,
 * asymmetric branching water jets, and collapsing outer mist curtain). Prewarmed on startup
 * so shader compilation never hitches on the first impact.
 */
export class WaterPlumes {
  readonly mesh: Mesh;
  readonly #material: ShaderMaterial;
  readonly #matrices: Float32Array;
  readonly #paramsA: Float32Array;
  readonly #paramsB: Float32Array;
  readonly #capacity: number;
  readonly #cameraPos = new Vector3();
  readonly #fogColor = new Color3();
  #count = 0;
  #prevCount = -1;

  constructor(scene: Scene, capacity: number, lighting: LightingConfig) {
    registerShader();
    this.#capacity = capacity;
    const mesh = new Mesh('navalWaterPlumes', scene);
    buildLathe().applyToMesh(mesh, false);
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.doNotSyncBoundingInfo = true;
    mesh.renderingGroupId = 1;
    this.mesh = mesh;

    this.#matrices = new Float32Array(capacity * 16);
    this.#paramsA = new Float32Array(capacity * 4);
    this.#paramsB = new Float32Array(capacity * 4);
    mesh.thinInstanceSetBuffer('matrix', this.#matrices, 16, false);
    mesh.thinInstanceRegisterAttribute('plumeA', 4);
    mesh.thinInstanceRegisterAttribute('plumeB', 4);
    mesh.thinInstanceSetBuffer('plumeA', this.#paramsA, 4, false);
    mesh.thinInstanceSetBuffer('plumeB', this.#paramsB, 4, false);
    // One degenerate (all-zero, clipped) instance compiles the instanced program up front.
    mesh.thinInstanceCount = 1;

    const mat = new ShaderMaterial(
      'navalWaterPlumeMat',
      scene,
      { vertex: SHADER, fragment: SHADER },
      {
        attributes: ['position', 'plumeA', 'plumeB'],
        uniforms: [
          'world',
          'viewProjection',
          'uGravity',
          'uCameraPos',
          'uSunDir',
          'uSunColor',
          'uAmbient',
          'uWaterColor',
          'uDeepWaterColor',
          'uFlashColor',
          'uFogColor',
          'uFogDensity',
          'uWaterLevel',
          'uCameraUnderwater',
          'uUnderwaterFog',
        ],
        needAlphaBlending: true,
      },
    );
    mat.backFaceCulling = false;
    mat.disableDepthWrite = true;
    mat.setFloat('uGravity', 9.81 * NAVAL_FX_CONFIG.waterGravityScale);
    mat.setColor3('uFlashColor', new Color3(1.0, 0.56, 0.22));
    mat.setFloat('uWaterLevel', 0);
    mat.setFloat('uCameraUnderwater', 0);
    mat.setColor3('uUnderwaterFog', lighting.underwaterFog);
    mesh.material = mat;
    this.#material = mat;
    this.applyLighting(lighting);
  }

  get count(): number {
    return this.#count;
  }

  applyLighting(lighting: LightingConfig): void {
    const mat = this.#material;
    mat.setVector3('uSunDir', lighting.sunDirection);
    mat.setColor3('uSunColor', lighting.sunColor.scale(Math.min(1.25, lighting.sunIntensity)));
    mat.setColor3(
      'uAmbient',
      lighting.skyLightColor.scale(lighting.skyLightIntensity * 0.58).add(lighting.ambientColor),
    );
    mat.setColor3('uWaterColor', lighting.foamColor.scale(0.95));
    // Aerated seawater shadow tint matches the ocean's shallow Atlantic green-grey tone.
    mat.setColor3('uDeepWaterColor', Color3.Lerp(lighting.seaShallow, lighting.foamColor, 0.42));
    mat.setColor3('uUnderwaterFog', lighting.underwaterFog);
  }

  /** Starts a frame's instance list. */
  begin(): void {
    this.#count = 0;
  }

  /** Adds one plume element instance (allocation-free). Returns false once the pool is full. */
  push(
    x: number,
    y: number,
    z: number,
    ageS: number,
    apexM: number,
    radiusM: number,
    seed: number,
    shell: number,
    flash: number,
    leanX: number,
    leanZ: number,
  ): boolean {
    if (this.#count >= this.#capacity) return false;
    const i = this.#count++;
    const m = this.#matrices;
    const o = i * 16;
    m.fill(0, o, o + 16);
    m[o] = 1;
    m[o + 5] = 1;
    m[o + 10] = 1;
    m[o + 15] = 1;
    m[o + 12] = x;
    m[o + 13] = y;
    m[o + 14] = z;
    const a = i * 4;
    this.#paramsA[a] = ageS;
    this.#paramsA[a + 1] = apexM;
    this.#paramsA[a + 2] = radiusM;
    this.#paramsA[a + 3] = seed;
    this.#paramsB[a] = shell;
    this.#paramsB[a + 1] = flash;
    this.#paramsB[a + 2] = leanX;
    this.#paramsB[a + 3] = leanZ;
    return true;
  }

  /** Uploads this frame's instances and camera/fog/waterline state. */
  end(
    cameraPos: Vector3,
    fogColor: Color3,
    fogDensity: number,
    waterLevel = 0,
    cameraUnderwater = false,
  ): void {
    const mesh = this.mesh;
    if (this.#count === 0 && this.#prevCount === 0) return;
    // Never drop to zero instances: that would switch the material to its non-instanced
    // variant and recompile on the next explosion. Idle = one all-zero (clipped) matrix.
    if (this.#count === 0) this.#matrices.fill(0, 0, 16);
    mesh.thinInstanceCount = Math.max(1, this.#count);
    mesh.thinInstanceBufferUpdated('matrix');
    mesh.thinInstanceBufferUpdated('plumeA');
    mesh.thinInstanceBufferUpdated('plumeB');
    this.#prevCount = this.#count;
    this.#cameraPos.copyFrom(cameraPos);
    this.#fogColor.copyFrom(fogColor);
    this.#material.setVector3('uCameraPos', this.#cameraPos);
    this.#material.setColor3('uFogColor', this.#fogColor);
    this.#material.setFloat('uFogDensity', fogDensity);
    this.#material.setFloat('uWaterLevel', waterLevel);
    this.#material.setFloat('uCameraUnderwater', cameraUnderwater ? 1 : 0);
  }

  dispose(): void {
    this.#material.dispose();
    this.mesh.dispose();
  }
}

/** Unit lathe: rings at heights v in [0, 1] around the unit circle (x, z). */
function buildLathe(): VertexData {
  const positions = new Float32Array(RINGS * (SEGMENTS + 1) * 3);
  const normals = new Float32Array(positions.length);
  const indices = new Uint32Array((RINGS - 1) * SEGMENTS * 6);
  let p = 0;
  for (let r = 0; r < RINGS; r++) {
    const v = r / (RINGS - 1);
    for (let s = 0; s <= SEGMENTS; s++) {
      const a = (s / SEGMENTS) * Math.PI * 2;
      positions[p] = Math.cos(a);
      positions[p + 1] = v;
      positions[p + 2] = Math.sin(a);
      normals[p] = Math.cos(a);
      normals[p + 2] = Math.sin(a);
      p += 3;
    }
  }
  let k = 0;
  const row = SEGMENTS + 1;
  for (let r = 0; r < RINGS - 1; r++) {
    for (let s = 0; s < SEGMENTS; s++) {
      const a = r * row + s;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices[k++] = a;
      indices[k++] = c;
      indices[k++] = b;
      indices[k++] = b;
      indices[k++] = c;
      indices[k++] = d;
    }
  }
  const data = new VertexData();
  data.positions = positions;
  data.normals = normals;
  data.indices = indices;
  return data;
}
