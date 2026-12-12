import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { Effect } from '@babylonjs/core/Materials/effect';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
// Side effect: registers the particle effect factory on the engine (tree-shaken Babylon).
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Particles/particleSystemComponent';
import { Scene } from '@babylonjs/core/scene';
import { browserFrameScheduler, type FrameScheduler } from '../core/gameLoop.ts';
import type { Disposable } from '../core/lifecycle.ts';
import { MENU_SCORE } from '../core/menuTiming.ts';
import { DEFAULT_GRAPHICS_QUALITY, type GraphicsQuality } from '../core/visualSettings.ts';
import { DEFAULT_PROPULSION_CONFIG } from '../simulation/config.ts';
import { clamp, DEG_TO_RAD } from '../simulation/math.ts';
import { rpmForSteadySpeed } from '../simulation/propulsion.ts';
import { createMerchantShip } from '../simulation/ships.ts';
import type { NavalShipState } from '../simulation/types.ts';
import { createPose } from './coordinates.ts';
import { Environment } from './environment.ts';
import { getLightingConfig, type LightingConfig } from './lighting.ts';
import { cloudAtlas } from './naval/navalTextures.ts';
import { SHIP_CLASS_PROFILES } from './naval/shipProfiles.ts';
import { Ocean } from './ocean.ts';
import { PeriscopeOpticsPass } from './periscopeOpticsPass.ts';
import { getQualityProfile, type QualityProfile } from './quality.ts';
import { MERCHANT_DIMENSIONS } from './ships/merchantGeometry.ts';
import { MerchantMaterialSet, MerchantShip } from './ships/merchantShip.ts';
import { Uboat } from './uboat/uboat.ts';
import { SurfaceWake } from './wake.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from './waves.ts';

export type MenuScenePhase = 'gate' | 'menu' | 'departing';

/** Deterministic cinematic state machine driving the two-shot Silent Hunter style intro. */
export type MenuCinematicState =
  'PERISCOPE_IDLE' | 'CINEMATIC_TRANSITION' | 'SUBMARINE_REVEAL' | 'MAIN_MENU_IDLE';

/**
 * Tunable framing, choreography and atmosphere parameters for the 3D main-menu scene.
 * Keeps all provisional composition values in one place (never hard-coded in shaders or UI).
 */
export interface MenuSceneConfig {
  /** Base menu camera offset from submarine midships in submarine-aligned space (metres). */
  readonly cameraOffsetX: number;
  readonly cameraOffsetY: number;
  readonly cameraOffsetZ: number;
  /** Low bow-quarter starting shot as the iris opens onto the Type VIIC before easing out. */
  readonly gateOffsetX: number;
  readonly gateOffsetY: number;
  readonly gateOffsetZ: number;
  /** Target offset relative to submarine midships along hull (+Z = forward, +Y = up). */
  readonly targetOffsetY: number;
  readonly targetOffsetZ: number;
  /** Target Z focus toward the bow/conning tower at the start of the submarine reveal. */
  readonly gateTargetZ: number;
  /** Vertical field of view (radians) once settled in the menu. */
  readonly fovRad: number;
  /** Slightly tighter FOV at the start of the submarine reveal for monumental scale. */
  readonly gateFovRad: number;
  /** Horizontal composition shift (fraction of visible half-width) placing the boat on the right. */
  readonly rightShiftFraction: number;
  /** Duration (s) of the submarine reveal ease-out into wide hero framing. */
  readonly revealDurationS: number;
  /** Duration (s) of the live 3D alarm-dive sequence on "Begin patrol". */
  readonly departDurationS: number;
  /** Steady surfaced patrol headway (m/s) so bow foam, wake and screws animate organically. */
  readonly patrolSpeedMps: number;
  /** Keel depth (m): authentic North Atlantic surface trim (4.74 m design waterline). */
  readonly trimDepthM: number;
  /** Periscope extension in [0, 1] for iconic Type VIIC silhouette balance. */
  readonly periscopeExtension: number;
  /** Number of 3D atmospheric rain streaks on high/medium profiles. */
  readonly rainStreakCount: number;
  /** Attack periscope viewing range to the broadside WWII merchant cargo ship (metres). */
  readonly periscopeRangeM: number;
  /** Attack periscope lens height above calm sea surface (metres). */
  readonly periscopeHeightM: number;
  /** Attack periscope vertical field of view on landscape viewports (radians). */
  readonly periscopeFovRad: number;
  /** Vertical aim point on the merchant vessel so the horizon aligns with the reticle (metres). */
  readonly periscopeTargetY: number;
  /** Merchant vessel broadside course in degrees (nearly perpendicular for clear silhouette). */
  readonly merchantHeadingDeg: number;
  /** Merchant vessel cruising speed (m/s, ~9 knots WWII convoy speed). */
  readonly merchantSpeedMps: number;
}

export const DEFAULT_MENU_SCENE_CONFIG: MenuSceneConfig = Object.freeze({
  cameraOffsetX: -50,
  cameraOffsetY: 4.4,
  cameraOffsetZ: 56,
  gateOffsetX: -17,
  gateOffsetY: 2.45,
  gateOffsetZ: 46,
  targetOffsetY: 4.9,
  targetOffsetZ: 1.5,
  gateTargetZ: 12,
  fovRad: 0.54,
  gateFovRad: 0.44,
  rightShiftFraction: 0.32,
  revealDurationS: MENU_SCORE.cutLeadS + MENU_SCORE.pullbackS,
  departDurationS: 5.9,
  patrolSpeedMps: 3.8,
  trimDepthM: 4.74,
  periscopeExtension: 0.52,
  rainStreakCount: 440,
  periscopeRangeM: 470,
  periscopeHeightM: 2.15,
  periscopeFovRad: 0.315,
  periscopeTargetY: 4.4,
  merchantHeadingDeg: 86,
  merchantSpeedMps: 4.5,
});

/** World-space origin offset isolating the periscope hunt corridor from the U-boat corridor. */
const PERISCOPE_CORRIDOR_X = 1800;
/** Merchant funnel top in local ship space (derived from `MERCHANT_DIMENSIONS.funnelTopY`). */
const MERCHANT_FUNNEL_LOCAL = Object.freeze({ x: 0, y: MERCHANT_DIMENSIONS.funnelTopY, z: -6.15 });

/** Slightly heavier North Atlantic storm swell derived from the shared wave spectrum. */
export const MENU_WAVE_COMPONENTS: readonly WaveComponent[] = Object.freeze(
  DEFAULT_WAVE_COMPONENTS.map((w, index) =>
    Object.freeze({
      ...w,
      amplitudeM: w.amplitudeM * (index < 3 ? 1.32 : 1.15),
      steepness: Math.min(0.4, w.steepness * 1.12),
    }),
  ),
);

/** The two sets face different compass directions. Anchor the moon in each set, never to the camera. */
export function menuMoonDirection(
  scope: boolean,
  aspect: number,
  config = DEFAULT_MENU_SCENE_CONFIG,
  out = new Vector3(),
): Vector3 {
  if (scope) return out.set(-0.057, -0.077, -1).normalize();
  const bearing = Math.atan2(-config.cameraOffsetX, config.targetOffsetZ - config.cameraOffsetZ);
  const azimuth = bearing + clamp(0.043 * aspect, 0.05, 0.085);
  return out.set(-Math.sin(azimuth), -0.144, -Math.cos(azimuth)).normalize();
}

/** Cold rim light over a dark sea. Use the patrol night palette with a separate bearing for each shot. */
export const MENU_LIGHTING: LightingConfig = Object.freeze({
  ...getLightingConfig('night'),
  sunDirection: menuMoonDirection(false, 16 / 9),
});

export interface MenuCameraFrame {
  readonly camX: number;
  readonly camY: number;
  readonly camZ: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly targetZ: number;
  readonly fovRad: number;
}

export interface MenuDivePose {
  readonly depthM: number;
  readonly pitchRad: number;
  readonly speedMps: number;
  readonly planeAngle: number;
  readonly periscopeExtension: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeInOutQuad(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

/**
 * Deterministic distant storm/horizon flash intensity in [0, 1] at `timeS`.
 * Fires briefly inside ~11.5 s windows with a natural secondary flicker so tension
 * builds organically without strobing.
 */
export function stormFlashIntensity(timeS: number): number {
  const bucketS = 11.5;
  const k = Math.floor(timeS / bucketS);
  const startS = k * bucketS + 2.2 + hash01(k * 7 + 13) * 5.8;
  const age = timeS - startS;
  if (age < 0 || age > 1.6) return 0;
  const strength = 0.5 + 0.5 * hash01(k * 11 + 5);
  const primary = Math.exp(-age * 5.2);
  const secondary = age > 0.19 ? 0.62 * Math.exp(-(age - 0.19) * 8.5) : 0;
  return clamp(strength * (primary + secondary), 0, 1);
}

/**
 * Computes the Type VIIC's live 3D alarm-dive kinematics as `departProgress` runs 0 -> 1.
 * At 0 she rides in surface trim; by 1 she plunges bow-first beneath the waves.
 */
export function computeMenuDivePose(
  departProgress: number,
  config: MenuSceneConfig = DEFAULT_MENU_SCENE_CONFIG,
): MenuDivePose {
  const p = clamp(departProgress, 0, 1);
  if (p <= 0) {
    return {
      depthM: config.trimDepthM,
      pitchRad: 0,
      speedMps: config.patrolSpeedMps,
      planeAngle: 0,
      periscopeExtension: config.periscopeExtension,
    };
  }
  const diveCurve = p * p * (3 - 2 * p);
  const plunge = Math.pow(p, 1.55);
  return {
    depthM: config.trimDepthM + plunge * 8.2,
    // Positive pitchRad dips the bow (+Z) downward in Babylon left-handed Y-up.
    pitchRad: Math.sin(Math.min(1, p * 1.25) * (Math.PI / 2)) * 0.21,
    speedMps: config.patrolSpeedMps + diveCurve * 2.1,
    planeAngle: Math.min(1, p * 3.2),
    periscopeExtension: config.periscopeExtension * (1 - Math.min(1, p * 2.2)),
  };
}

/**
 * Pure, deterministic attack-periscope camera framing for the initial hunt sequence.
 * Tracks the broadside WWII merchant cargo ship from sea-skimming periscope height with
 * gentle wave-synchronized heave/pitch and subtle stalking sweep, adapting FOV on portrait
 * screens so the full cargo silhouette remains legible inside the circular mask.
 */
export function computePeriscopeCameraFrame(
  aspect: number,
  merchantX: number,
  merchantZ: number,
  timeS: number,
  reducedMotion: boolean,
  config: MenuSceneConfig = DEFAULT_MENU_SCENE_CONFIG,
  waves: readonly WaveComponent[] = MENU_WAVE_COMPONENTS,
  focusProgress = 1,
): MenuCameraFrame {
  const safeAspect = clamp(Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9, 0.42, 3.2);
  // Portrait viewports shrink the circular aperture width in proportion to aspect; widen FOV
  // moderately so the 118 m broadside cargo ship never clips at the circular mask edge.
  const portraitFovScale = safeAspect < 1 ? clamp(1 / safeAspect, 1, 2.3) : 1;
  const focus = reducedMotion ? 1 : easeInOutQuad(focusProgress);
  const fovRad = config.periscopeFovRad * portraitFovScale * lerp(1.24, 1, focus);

  const camX = merchantX;
  const camZ = merchantZ - config.periscopeRangeM;

  const waveCenter = sampleWaveHeight(camX, camZ, timeS, waves);
  const waveFore = sampleWaveHeight(camX, camZ + 8, timeS, waves);
  const waveSlope = (waveFore - waveCenter) / 8;

  const motion = reducedMotion ? 0 : 1;
  const waveHeave = waveCenter * 0.42 * motion;
  const gentleBreath = Math.sin(timeS * 0.38) * 0.09 * motion;
  const camY = Math.max(waveCenter + 1.35, config.periscopeHeightM + waveHeave + gentleBreath);

  // Subtle slow bearing drift & restrained wave-driven pitch — calm, tense, never shaky.
  const leadDriftX = Math.sin(timeS * 0.12) * 3.8 * motion;
  const pitchNodY = (waveSlope * 8.5 + Math.sin(timeS * 0.28 + 0.8) * 0.52) * motion;

  return {
    camX,
    camY,
    camZ,
    targetX: merchantX + leadDriftX - (1 - focus) * 21,
    targetY: config.periscopeTargetY + pitchNodY,
    targetZ: merchantZ,
    fovRad,
  };
}

/**
 * Pure, deterministic external camera composition for the Type VIIC reveal and main menu
 * across desktop, ultrawide, tablet and mobile viewports: low three-quarter bow start easing
 * into a wide heroic silhouette with subtle, stately drift and alarm-dive push-in.
 */
export function computeMenuCameraFrame(
  aspect: number,
  subZ: number,
  timeS: number,
  reducedMotion: boolean,
  config: MenuSceneConfig = DEFAULT_MENU_SCENE_CONFIG,
  revealProgress = 1,
  departProgress = 0,
): MenuCameraFrame {
  const safeAspect = clamp(Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9, 0.42, 3.2);
  const narrowScale = safeAspect < 1.35 ? clamp(1.35 / safeAspect, 1, 3.25) : 1;
  const wideScale = safeAspect > 2.0 ? clamp(2.0 / Math.min(safeAspect, 2.6), 0.86, 1) : 1;
  const distScale = narrowScale * wideScale;

  const reveal = reducedMotion ? 1 : easeInOutQuad(revealProgress);
  const depart = reducedMotion ? 0 : easeInOutQuad(departProgress);

  const drift = reducedMotion ? 0 : 1;
  // Restrained, slow cinematic camera sway (never an arcade orbit).
  const orbitAngle = Math.sin(timeS * 0.085) * 0.044 * Math.min(safeAspect, 1) * drift * reveal;
  const cosO = Math.cos(orbitAngle);
  const sinO = Math.sin(orbitAngle);

  const baseMenuX = config.cameraOffsetX * distScale;
  const baseMenuZ = config.cameraOffsetZ * distScale;
  const menuX = baseMenuX * cosO - baseMenuZ * sinO;
  const menuZ = baseMenuX * sinO + baseMenuZ * cosO;
  const menuY =
    config.cameraOffsetY * (0.86 + 0.14 * distScale) + Math.sin(timeS * 0.21) * 0.28 * drift;

  const revealScale = Math.min(distScale, 1.38);
  const startX = config.gateOffsetX * revealScale + Math.sin(timeS * 0.14) * 0.55 * drift;
  const startY = config.gateOffsetY + Math.sin(timeS * 0.22) * 0.18 * drift;
  const startZ = config.gateOffsetZ * revealScale + Math.cos(timeS * 0.12) * 0.45 * drift;

  // Ease smoothly from the low three-quarter bow reveal out to the wide heroic menu composition.
  let camX = lerp(startX, menuX, reveal);
  let camY = lerp(startY, menuY, reveal);
  let camZ = subZ + lerp(startZ, menuZ, reveal);

  // During alarm dive departure, glide closer and lower toward the plunging conning tower.
  if (depart > 0) {
    camX = lerp(camX, -32 * Math.min(distScale, 1.25), depart);
    camY = lerp(camY, 3.2, depart);
    camZ = subZ + lerp(camZ - subZ, 30 * Math.min(distScale, 1.25), depart);
  }

  const baseTargetZ = subZ + lerp(config.gateTargetZ, config.targetOffsetZ, reveal);
  const lookX = -camX;
  const targetY = lerp(2.7, config.targetOffsetY, reveal);
  const lookY = targetY - camY;
  const lookZ = baseTargetZ - camZ;
  const dist = Math.hypot(lookX, lookY, lookZ) || 1;
  const fx = lookX / dist;
  const fz = lookZ / dist;

  // Left-handed Babylon Right = normalize(cross((0, 1, 0), forward)) = normalize(fz, 0, -fx).
  const rLen = Math.hypot(fz, fx) || 1;
  const rightX = fz / rLen;
  const rightZ = -fx / rLen;

  // Shift target left (-Right) in menu phase so the submarine occupies the right half clearly.
  // Keep more centered at the dramatic reveal start and ease back toward center on alarm dive.
  const portraitBlend = clamp((safeAspect - 0.65) / (1.35 - 0.65), 0, 1);
  const shiftSmooth = portraitBlend * portraitBlend * (3 - 2 * portraitBlend);
  const effectiveAspect = Math.min(safeAspect, 1.95);
  const fovRad = lerp(config.gateFovRad, config.fovRad, reveal) - depart * 0.05;
  const halfHeight = dist * Math.tan(fovRad * 0.5);
  const halfWidth = halfHeight * effectiveAspect;
  const phaseShiftWeight = (0.35 + 0.65 * reveal) * (1 - depart * 0.72);
  const shiftM = halfWidth * config.rightShiftFraction * shiftSmooth * phaseShiftWeight;

  const portraitLiftY = (1 - shiftSmooth) * 4.2 * reveal;
  const diveTargetDropY = depart * (config.targetOffsetY + 0.2);

  return {
    camX,
    camY,
    camZ,
    targetX: -rightX * shiftM,
    targetY: targetY + portraitLiftY - diveTargetDropY,
    targetZ: baseTargetZ - rightZ * shiftM,
    fovRad,
  };
}

const RAIN_SHADER = 'greyWolvesMenuRain';

const RAIN_VERTEX = /* glsl */ `
precision highp float;

attribute vec3 position;
attribute vec2 uv;  // local quad corner in [-0.5, 0.5]
attribute vec2 uv2; // (seed, speedScale)

uniform mat4 viewProjection;
uniform vec3 uCamPos;
uniform float uTime;

varying float vAlpha;

void main(void) {
  vec3 boxSize = vec3(76.0, 32.0, 76.0);
  float speed = 17.0 * uv2.y;
  float gust = 3.8 + sin(uTime * 0.45) * 1.1;
  vec3 wind = vec3(gust, -speed, -2.1);

  vec3 rel = position + wind * uTime - uCamPos;
  vec3 wrapped = mod(rel + boxSize * 0.5, boxSize) - boxSize * 0.5;
  vec3 worldCenter = uCamPos + wrapped;

  vec3 fallDir = normalize(wind);
  vec3 toCam = normalize(uCamPos - worldCenter);
  vec3 side = normalize(cross(toCam, fallDir));

  float streakWidth = 0.022;
  float streakLen = 0.72 + 0.36 * uv2.x;
  vec3 worldPos = worldCenter + side * (uv.x * streakWidth) + fallDir * (uv.y * streakLen);

  float dist = length(wrapped);
  float nearFade = smoothstep(4.5, 11.5, dist);
  float farFade = 1.0 - smoothstep(26.0, 42.0, dist);
  float tipFade = 1.0 - abs(uv.y * 2.0);
  vAlpha = nearFade * farFade * tipFade * (0.09 + 0.1 * uv2.x);

  gl_Position = viewProjection * vec4(worldPos, 1.0);
}
`;

const RAIN_FRAGMENT = /* glsl */ `
precision highp float;

varying float vAlpha;

void main(void) {
  if (vAlpha <= 0.004) discard;
  gl_FragColor = vec4(0.76, 0.82, 0.87, vAlpha);
}
`;

let rainShaderRegistered = false;
function registerRainShader(): void {
  if (rainShaderRegistered) return;
  Effect.ShadersStore[`${RAIN_SHADER}VertexShader`] = RAIN_VERTEX;
  Effect.ShadersStore[`${RAIN_SHADER}FragmentShader`] = RAIN_FRAGMENT;
  rainShaderRegistered = true;
}

function hash01(n: number): number {
  let h = Math.imul(n | 0, 0x2c1b3c6d) ^ 0x297a2d39;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function buildRainMesh(scene: Scene, count: number): { mesh: Mesh; material: ShaderMaterial } {
  registerRainShader();
  const positions = new Float32Array(count * 4 * 3);
  const uvs = new Float32Array(count * 4 * 2);
  const uvs2 = new Float32Array(count * 4 * 2);
  const indices = new Uint32Array(count * 6);

  const corners: readonly (readonly [number, number])[] = [
    [-0.5, -0.5],
    [0.5, -0.5],
    [0.5, 0.5],
    [-0.5, 0.5],
  ];

  for (let i = 0; i < count; i++) {
    const cx = (hash01(i * 11 + 1) - 0.5) * 76;
    const cy = (hash01(i * 13 + 3) - 0.5) * 32;
    const cz = (hash01(i * 17 + 7) - 0.5) * 76;
    const seed = hash01(i * 19 + 5);
    const speedScale = 0.8 + 0.45 * hash01(i * 23 + 9);

    const vBase = i * 4;
    for (let c = 0; c < corners.length; c++) {
      const corner = corners[c];
      if (!corner) continue;
      const [u, v] = corner;
      const pOff = (vBase + c) * 3;
      positions[pOff] = cx;
      positions[pOff + 1] = cy;
      positions[pOff + 2] = cz;

      const uOff = (vBase + c) * 2;
      uvs[uOff] = u;
      uvs[uOff + 1] = v;
      uvs2[uOff] = seed;
      uvs2[uOff + 1] = speedScale;
    }

    const iOff = i * 6;
    indices[iOff] = vBase;
    indices[iOff + 1] = vBase + 1;
    indices[iOff + 2] = vBase + 2;
    indices[iOff + 3] = vBase;
    indices[iOff + 4] = vBase + 2;
    indices[iOff + 5] = vBase + 3;
  }

  const mesh = new Mesh('menuRain', scene);
  const vd = new VertexData();
  vd.positions = positions;
  vd.uvs = uvs;
  vd.uvs2 = uvs2;
  vd.indices = indices;
  vd.applyToMesh(mesh, false);
  mesh.isPickable = false;
  mesh.alwaysSelectAsActiveMesh = true;
  mesh.doNotSyncBoundingInfo = true;

  const material = new ShaderMaterial(
    'menuRainMaterial',
    scene,
    { vertex: RAIN_SHADER, fragment: RAIN_SHADER },
    {
      attributes: ['position', 'uv', 'uv2'],
      uniforms: ['viewProjection', 'uCamPos', 'uTime'],
      needAlphaBlending: true,
    },
  );
  material.backFaceCulling = false;
  material.disableDepthWrite = true;
  material.setFloat('uTime', 0);
  material.setVector3('uCamPos', Vector3.Zero());
  mesh.material = material;

  return { mesh, material };
}

function buildFunnelSmoke(
  scene: Scene,
  emitter: Vector3,
  merchantVelX: number,
  merchantVelZ: number,
  isHeadless: boolean,
): { system: ParticleSystem; texture: RawTexture } {
  const atlas = cloudAtlas(isHeadless ? 16 : 64, 4109);
  const texture = RawTexture.CreateRGBATexture(
    atlas.data,
    atlas.width,
    atlas.height,
    scene,
    true,
    false,
    Texture.TRILINEAR_SAMPLINGMODE,
  );
  texture.name = 'menuFunnelSmokeTex';
  texture.hasAlpha = true;
  texture.wrapU = Texture.CLAMP_ADDRESSMODE;
  texture.wrapV = Texture.CLAMP_ADDRESSMODE;

  const system = new ParticleSystem('menuFunnelSmoke', 42, scene);
  system.particleTexture = texture;
  system.emitter = emitter;
  system.isAnimationSheetEnabled = true;
  system.spriteCellWidth = atlas.width / 2;
  system.spriteCellHeight = atlas.height / 2;
  system.startSpriteCellID = 0;
  system.endSpriteCellID = 3;
  system.spriteRandomStartCell = true;
  system.spriteCellChangeSpeed = 0;

  system.minEmitBox = new Vector3(-0.7, -0.2, -0.7);
  system.maxEmitBox = new Vector3(0.7, 0.4, 0.7);
  // Subtle coal smoke trailing aft in the North Atlantic wind.
  const trailX = -merchantVelX * 0.78 - 1.6;
  const trailZ = -merchantVelZ * 0.78 - 0.9;
  system.direction1 = new Vector3(trailX - 1.0, 2.2, trailZ - 0.8);
  system.direction2 = new Vector3(trailX + 0.6, 3.4, trailZ + 0.6);
  system.gravity = new Vector3(-0.35, 0.25, -0.15);
  system.minEmitPower = 0.85;
  system.maxEmitPower = 1.2;
  system.emitRate = 5.5;
  system.minLifeTime = 4.6;
  system.maxLifeTime = 6.8;
  system.minSize = 2.6;
  system.maxSize = 3.6;
  system.addSizeGradient(0, 2.6, 3.2);
  system.addSizeGradient(0.4, 6.2, 7.6);
  system.addSizeGradient(1, 10.5, 13.0);
  system.minAngularSpeed = -0.22;
  system.maxAngularSpeed = 0.22;
  system.blendMode = ParticleSystem.BLENDMODE_STANDARD;
  system.addColorGradient(0, new Color4(0.18, 0.2, 0.23, 0));
  system.addColorGradient(0.12, new Color4(0.2, 0.23, 0.26, 0.32));
  system.addColorGradient(0.55, new Color4(0.28, 0.32, 0.36, 0.18));
  system.addColorGradient(1, new Color4(0.36, 0.41, 0.45, 0));
  system.preWarmCycles = isHeadless ? 0 : 18;
  system.preWarmStepOffset = 10;

  return { system, texture };
}

export interface MenuSceneOptions {
  readonly quality?: GraphicsQuality;
  readonly reducedMotion?: boolean;
  readonly initialPhase?: MenuScenePhase;
  readonly initialCinematicState?: MenuCinematicState;
  readonly scheduler?: FrameScheduler;
  readonly host?: Window;
  readonly config?: MenuSceneConfig;
}

/**
 * Dedicated, lightweight Babylon.js scene for the cinematic main menu intro:
 * preloads both the canonical WWII merchant cargo ship (initial attack-periscope hunt)
 * and the canonical Type VIIC U-boat (external reveal & main menu backdrop) inside one
 * shared moonlit North Atlantic ocean environment, so the camera switch hidden inside
 * the optical iris occurs with zero asset loading or shader stutter. Fully disposed
 * before gameplay begins.
 */
export class MenuScene implements Disposable {
  readonly scene: Scene;
  readonly #engine: AbstractEngine;
  readonly #config: MenuSceneConfig;
  readonly #scheduler: FrameScheduler;
  readonly #host: Window | null;
  readonly #reducedMotion: boolean;
  readonly #isHeadless: boolean;
  readonly #environment: Environment;
  readonly #stormLight: DirectionalLight;
  readonly #ocean: Ocean;
  readonly #uboat: Uboat;
  readonly #wake: SurfaceWake;
  readonly #merchantMaterials: MerchantMaterialSet;
  readonly #merchant: MerchantShip;
  readonly #merchantState: {
    -readonly [K in keyof NavalShipState]: NavalShipState[K];
  };
  readonly #merchantPos: { x: number; z: number };
  readonly #funnelTip = new Vector3();
  readonly #funnelSmoke: ParticleSystem;
  readonly #funnelSmokeTex: RawTexture;
  readonly #camera: FreeCamera;
  readonly #periscopeOptics: PeriscopeOpticsPass;
  readonly #rainMesh: Mesh;
  readonly #rainMat: ShaderMaterial;
  readonly #pose = createPose();
  readonly #target = new Vector3();
  readonly #moonRays = new Vector3();
  #moonAspect = 0;

  #phase: MenuScenePhase;
  #cinematicState: MenuCinematicState;
  #revealProgress: number;
  #focusProgress = 0;
  #departProgress = 0;
  #subZ = 24;
  #timeS = 8.4;
  #lastMs = -1;
  #frameHandle: number | null = null;
  #paused = false;
  #smokeActive = false;
  #rainAllowed = true;
  #disposed = false;

  constructor(engine: AbstractEngine, options: MenuSceneOptions = {}) {
    this.#engine = engine;
    this.#config = options.config ?? DEFAULT_MENU_SCENE_CONFIG;
    this.#scheduler = options.scheduler ?? browserFrameScheduler;
    this.#host = options.host ?? (typeof window !== 'undefined' ? window : null);
    this.#reducedMotion = options.reducedMotion ?? false;
    this.#isHeadless = !engine.getRenderingCanvas();
    this.#phase = options.initialPhase ?? 'gate';
    this.#cinematicState =
      options.initialCinematicState ??
      (this.#phase === 'gate'
        ? 'PERISCOPE_IDLE'
        : this.#reducedMotion
          ? 'MAIN_MENU_IDLE'
          : 'SUBMARINE_REVEAL');
    this.#revealProgress = this.#cinematicState === 'MAIN_MENU_IDLE' || this.#reducedMotion ? 1 : 0;

    const quality: GraphicsQuality = options.quality ?? DEFAULT_GRAPHICS_QUALITY;
    const profile: QualityProfile = getQualityProfile(quality);
    this.#rainAllowed = profile.id !== 'low';

    const scene = new Scene(engine);
    scene.skipPointerMovePicking = true;
    scene.skipPointerDownPicking = true;
    scene.skipPointerUpPicking = true;
    this.scene = scene;

    this.#camera = new FreeCamera(
      'menuCamera',
      new Vector3(
        this.#config.cameraOffsetX,
        this.#config.cameraOffsetY,
        this.#config.cameraOffsetZ,
      ),
      scene,
    );
    this.#camera.fov = this.#config.fovRad;
    this.#camera.minZ = 0.6;
    this.#camera.maxZ = 3800;
    scene.activeCamera = this.#camera;

    this.#periscopeOptics = new PeriscopeOpticsPass(this.#camera, { quality });

    this.#environment = new Environment(scene, this.#camera.maxZ * 0.8, MENU_LIGHTING);

    // Soft blue fill keeps the unlit face readable without losing the silhouette.
    const hullFill = new DirectionalLight(
      'menuHullFill',
      new Vector3(0.68, -0.42, -0.6).normalize(),
      scene,
    );
    hullFill.diffuse = new Color3(0.22, 0.38, 0.56);
    hullFill.specular = new Color3(0.25, 0.39, 0.51);
    hullFill.intensity = 0.34;

    // Restrained distant North Atlantic weather horizon flash (subtle atmospheric accent).
    this.#stormLight = new DirectionalLight(
      'menuStormFlash',
      new Vector3(-0.62, -0.22, 0.75).normalize(),
      scene,
    );
    this.#stormLight.diffuse = new Color3(0.84, 0.9, 0.96);
    this.#stormLight.specular = new Color3(0.9, 0.94, 1.0);
    this.#stormLight.intensity = 0;

    this.#ocean = new Ocean(scene, profile, MENU_LIGHTING, undefined, MENU_WAVE_COMPONENTS);
    this.#uboat = new Uboat(
      scene,
      profile,
      MENU_LIGHTING,
      this.#isHeadless,
      MENU_WAVE_COMPONENTS,
      undefined,
      this.#ocean.optics,
    );
    this.#wake = new SurfaceWake(scene, profile, MENU_LIGHTING, MENU_WAVE_COMPONENTS);

    // Preload the canonical in-game WWII merchant cargo ship on the isolated periscope corridor.
    this.#merchantPos = { x: PERISCOPE_CORRIDOR_X, z: this.#config.periscopeRangeM };
    const initialMerchant = createMerchantShip({
      id: 'menu-merchant',
      name: 'SS Northwood',
      positionM: this.#merchantPos,
      headingDeg: this.#config.merchantHeadingDeg,
      speedMps: this.#config.merchantSpeedMps,
    });
    this.#merchantState = { ...initialMerchant, positionM: this.#merchantPos };
    this.#merchantMaterials = new MerchantMaterialSet(
      scene,
      profile,
      this.#isHeadless,
      this.#ocean,
    );
    this.#merchant = new MerchantShip(
      scene,
      this.#merchantState,
      this.#merchantMaterials,
      MENU_LIGHTING,
      null,
      SHIP_CLASS_PROFILES.merchantFreighter,
      'merchantShip',
      MENU_WAVE_COMPONENTS,
    );

    const headingRad = this.#config.merchantHeadingDeg * DEG_TO_RAD;
    const smoke = buildFunnelSmoke(
      scene,
      this.#funnelTip,
      Math.sin(headingRad) * this.#config.merchantSpeedMps,
      Math.cos(headingRad) * this.#config.merchantSpeedMps,
      this.#isHeadless,
    );
    this.#funnelSmoke = smoke.system;
    this.#funnelSmokeTex = smoke.texture;

    const rain = buildRainMesh(scene, this.#config.rainStreakCount);
    this.#rainMesh = rain.mesh;
    this.#rainMat = rain.material;

    this.#pose.depthM = this.#config.trimDepthM;
    this.#pose.speedMps = this.#config.patrolSpeedMps;
    this.#pose.periscopeExtension = this.#config.periscopeExtension;
    this.#prewarmWake();

    // Update both vessels once at frame 0 so world matrices and shaders are ready immediately.
    this.#uboat.update(this.#pose, this.#timeS, 0, this.#camera.position);
    this.#merchant.update(this.#merchantState, this.#timeS, 0);
    this.#syncFunnelTip();
    this.#syncSubjectVisibility();
    this.#prewarmShaders();

    this.#updateFrame(0);
    this.#renderScene();

    if (this.#host) {
      this.#host.document.addEventListener('visibilitychange', this.#onVisibility);
      if (this.#reducedMotion) {
        this.#host.addEventListener('resize', this.#onResize);
      }
    }

    if (!this.#reducedMotion) {
      this.#schedule();
    }
  }

  get cinematicState(): MenuCinematicState {
    return this.#cinematicState;
  }

  /** Which vessel the camera is currently framing (diagnostics & tests). */
  get activeSubject(): 'merchant' | 'submarine' {
    return this.#isPeriscopeView() ? 'merchant' : 'submarine';
  }

  /** Shared WebGL periscope optical post-process pass (active only during the periscope shot). */
  get periscopeOptics(): PeriscopeOpticsPass {
    return this.#periscopeOptics;
  }

  /** Transitions the deterministic 4-state intro camera and active subject cleanly. */
  setCinematicState(state: MenuCinematicState): void {
    if (this.#disposed || this.#cinematicState === state) return;
    const wasPeriscope = this.#isPeriscopeView();
    this.#cinematicState = state;

    if (state === 'PERISCOPE_IDLE') {
      this.#phase = 'gate';
      this.#focusProgress = 0;
      this.#revealProgress = 0;
    } else if (state === 'SUBMARINE_REVEAL') {
      this.#phase = 'menu';
      this.#revealProgress = this.#reducedMotion ? 1 : 0;
    } else if (state === 'MAIN_MENU_IDLE') {
      this.#phase = 'menu';
      if (this.#reducedMotion) this.#revealProgress = 1;
    }

    if (wasPeriscope !== this.#isPeriscopeView()) {
      this.#syncSubjectVisibility();
      if (this.#reducedMotion) {
        this.#updateFrame(0);
        this.#renderScene();
      }
    }
  }

  /** Synchronizes 3D camera choreography and alarm dive with the main menu phase. */
  setPhase(phase: MenuScenePhase): void {
    if (this.#disposed || this.#phase === phase) return;
    this.#phase = phase;
    if (phase === 'gate') {
      this.setCinematicState('PERISCOPE_IDLE');
    } else if (phase === 'departing') {
      this.#cinematicState = 'MAIN_MENU_IDLE';
      this.#revealProgress = 1;
      this.#departProgress = 0;
      this.#syncSubjectVisibility();
    } else if (phase === 'menu') {
      this.setCinematicState(this.#reducedMotion ? 'MAIN_MENU_IDLE' : 'SUBMARINE_REVEAL');
    }
  }

  /** Live graphics quality update when changed inside the Options panel. */
  setQuality(quality: GraphicsQuality): void {
    if (this.#disposed) return;
    const profile = getQualityProfile(quality);
    this.#rainAllowed = profile.id !== 'low';
    this.#periscopeOptics.setQuality(quality);
    this.#ocean.setQuality(profile);
    this.#uboat.setQuality(profile, this.#isHeadless);
    this.#merchantMaterials.setQuality(profile);
    this.#merchant.setQuality(profile);
    this.#wake.setQuality(profile);
    this.#syncSubjectVisibility();
    if (this.#reducedMotion) {
      this.#updateFrame(0);
      this.#renderScene();
    }
  }

  /** Advances the scene by `dtS` seconds and renders one frame (deterministic tests & resize). */
  stepAndRender(dtS: number): void {
    if (this.#disposed) return;
    this.#updateFrame(Math.max(0, dtS));
    this.#renderScene();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#cancelFrame();
    if (this.#host) {
      this.#host.document.removeEventListener('visibilitychange', this.#onVisibility);
      this.#host.removeEventListener('resize', this.#onResize);
    }
    this.#funnelSmoke.stop();
    this.#funnelSmoke.dispose();
    this.#funnelSmokeTex.dispose();
    this.#merchant.dispose();
    this.#merchantMaterials.dispose();
    this.#rainMesh.dispose();
    this.#rainMat.dispose();
    this.#periscopeOptics.dispose();
    this.#ocean.dispose();
    this.#uboat.dispose();
    this.#environment.dispose();
    this.scene.dispose();
  }

  #isPeriscopeView(): boolean {
    return (
      this.#phase !== 'departing' &&
      (this.#cinematicState === 'PERISCOPE_IDLE' || this.#cinematicState === 'CINEMATIC_TRANSITION')
    );
  }

  #alignMoon(aspect: number): void {
    this.#moonAspect = aspect;
    const rays = menuMoonDirection(this.#isPeriscopeView(), aspect, this.#config, this.#moonRays);
    this.#environment.setLightDirection(rays);
    this.#ocean.setLightDirection(rays);
  }

  #syncSubjectVisibility(): void {
    this.#alignMoon(this.#engine.getRenderWidth() / Math.max(1, this.#engine.getRenderHeight()));
    const periscope = this.#isPeriscopeView();
    this.#periscopeOptics.setActive(periscope);
    this.#merchant.root.setEnabled(periscope);
    // Keep subtle rain focused on the external Type VIIC shot so periscope optics stay clean.
    this.#rainMesh.setEnabled(!periscope && this.#rainAllowed);

    if (periscope && !this.#reducedMotion) {
      if (!this.#smokeActive) {
        this.#funnelSmoke.start();
        this.#smokeActive = true;
      }
    } else if (this.#smokeActive) {
      this.#funnelSmoke.stop();
      this.#smokeActive = false;
    }
  }

  /** Pre-compiles vessel & wake shaders into GPU cache before any camera switch. */
  #prewarmShaders(): void {
    if (this.#isHeadless) return;
    for (const mesh of this.scene.meshes) {
      const mat = mesh.material;
      if (!mat) continue;
      try {
        mat.forceCompilation(mesh);
      } catch {
        // Material compiles lazily if the engine declines eager compilation.
      }
    }
  }

  #prewarmWake(): void {
    const steps = 14;
    const stepDt = 1.6;
    const totalS = steps * stepDt;
    const startT = Math.max(0, this.#timeS - totalS);
    const startZ = this.#subZ - totalS * this.#config.patrolSpeedMps;
    for (let i = 0; i <= steps; i++) {
      const t = startT + i * stepDt;
      this.#pose.z = startZ + i * stepDt * this.#config.patrolSpeedMps;
      this.#wake.update(this.#pose, 1, t, stepDt);
    }
  }

  #syncFunnelTip(): void {
    Vector3.TransformCoordinatesFromFloatsToRef(
      MERCHANT_FUNNEL_LOCAL.x,
      MERCHANT_FUNNEL_LOCAL.y,
      MERCHANT_FUNNEL_LOCAL.z,
      this.#merchant.root.getWorldMatrix(),
      this.#funnelTip,
    );
  }

  #updateFrame(dtS: number): void {
    this.#timeS += dtS;
    const t = this.#timeS;
    this.#environment.setSkyTime(t);

    const rw = this.#engine.getRenderWidth() || 1280;
    const rh = this.#engine.getRenderHeight() || 720;
    const aspect = rw / Math.max(1, rh);
    // The engine can resize its render buffer after the window resize event.
    if (aspect !== this.#moonAspect) this.#alignMoon(aspect);

    if (this.#isPeriscopeView()) {
      const headingRad = this.#config.merchantHeadingDeg * DEG_TO_RAD;
      const dist = this.#config.merchantSpeedMps * dtS;
      this.#merchantPos.x += Math.sin(headingRad) * dist;
      this.#merchantPos.z += Math.cos(headingRad) * dist;

      this.#merchant.update(this.#merchantState, t, dtS);
      this.#syncFunnelTip();

      this.#focusProgress = Math.min(
        1,
        this.#focusProgress + dtS / (MENU_SCORE.firstBeatS + MENU_SCORE.pullbackS),
      );
      const frame = computePeriscopeCameraFrame(
        aspect,
        this.#merchantPos.x,
        this.#merchantPos.z,
        t,
        this.#reducedMotion,
        this.#config,
        MENU_WAVE_COMPONENTS,
        this.#focusProgress,
      );
      this.#camera.fov = frame.fovRad;
      this.#camera.position.set(frame.camX, frame.camY, frame.camZ);
      this.#target.set(frame.targetX, frame.targetY, frame.targetZ);
      this.#camera.setTarget(this.#target);

      this.#stormLight.intensity = 0;
      this.#ocean.setNavalFlash(0, 0, 0, 0);
      // Center high-detail Gerstner waves near the merchant so hull-waterline interaction is crisp.
      this.#ocean.update(
        this.#merchantPos.x,
        this.#merchantPos.z - 120,
        t,
        this.#camera.position,
        0,
      );
      return;
    }

    if (
      (this.#cinematicState === 'SUBMARINE_REVEAL' || this.#cinematicState === 'MAIN_MENU_IDLE') &&
      this.#phase === 'menu' &&
      this.#revealProgress < 1
    ) {
      this.#revealProgress = Math.min(1, this.#revealProgress + dtS / this.#config.revealDurationS);
    } else if (this.#phase === 'departing' && this.#departProgress < 1) {
      this.#departProgress = Math.min(1, this.#departProgress + dtS / this.#config.departDurationS);
    }

    const dive = computeMenuDivePose(
      this.#phase === 'departing' ? this.#departProgress : 0,
      this.#config,
    );
    this.#subZ += dive.speedMps * dtS;
    const subZ = this.#subZ;

    const frame = computeMenuCameraFrame(
      aspect,
      subZ,
      t,
      this.#reducedMotion,
      this.#config,
      this.#revealProgress,
      this.#phase === 'departing' ? this.#departProgress : 0,
    );
    this.#camera.fov = frame.fovRad;
    this.#camera.position.set(frame.camX, frame.camY, frame.camZ);
    this.#target.set(frame.targetX, frame.targetY, frame.targetZ);
    this.#camera.setTarget(this.#target);

    this.#pose.x = 0;
    this.#pose.z = subZ;
    this.#pose.depthM = dive.depthM;
    this.#pose.headingRad = 0;
    this.#pose.speedMps = dive.speedMps;
    this.#pose.pitchRad = dive.pitchRad;
    // Cinematic: the screws turn at the revolutions that hold this speed in the hull model.
    this.#pose.shaftRpm = rpmForSteadySpeed(dive.speedMps, 0, DEFAULT_PROPULSION_CONFIG);
    this.#pose.bowPlaneAngle = dive.planeAngle;
    this.#pose.sternPlaneAngle = dive.planeAngle;
    this.#pose.periscopeExtension = dive.periscopeExtension;

    this.#uboat.update(this.#pose, t, dtS, this.#camera.position);

    // Restrained distant flashes leave the moon as the dominant light.
    const flash = this.#reducedMotion ? 0 : stormFlashIntensity(t);
    this.#stormLight.intensity = flash * 0.14;
    if (flash > 0.01) {
      this.#ocean.setNavalFlash(135, 36, subZ - 145, flash * 0.28);
    } else {
      this.#ocean.setNavalFlash(0, 0, 0, 0);
    }

    this.#ocean.update(0, subZ, t, this.#camera.position, 0);
    this.#wake.update(this.#pose, this.#uboat.surfaceFactor, t, dtS);

    this.#rainMat.setFloat('uTime', this.#reducedMotion ? 1.7 : t);
    this.#rainMat.setVector3('uCamPos', this.#camera.position);
  }

  #renderScene(): void {
    this.#engine.beginFrame();
    this.scene.render();
    this.#engine.endFrame();
  }

  #schedule(): void {
    if (this.#disposed || this.#paused || this.#frameHandle !== null) return;
    this.#frameHandle = this.#scheduler.request(this.#onFrame);
  }

  #cancelFrame(): void {
    if (this.#frameHandle !== null) {
      this.#scheduler.cancel(this.#frameHandle);
      this.#frameHandle = null;
    }
    this.#lastMs = -1;
  }

  readonly #onFrame = (timeMs: number): void => {
    this.#frameHandle = null;
    if (this.#disposed || this.#paused) return;
    const dtS = this.#lastMs < 0 ? 0 : Math.min(0.1, Math.max(0, (timeMs - this.#lastMs) / 1000));
    this.#lastMs = timeMs;
    this.#updateFrame(dtS);
    this.#renderScene();
    if (!this.#reducedMotion) this.#schedule();
  };

  readonly #onVisibility = (): void => {
    if (this.#disposed || !this.#host) return;
    this.#paused = this.#host.document.hidden;
    if (this.#paused) {
      this.#cancelFrame();
    } else if (!this.#reducedMotion) {
      this.#schedule();
    }
  };

  readonly #onResize = (): void => {
    if (this.#disposed) return;
    this.#updateFrame(0);
    this.#renderScene();
  };
}
