import { Light } from '@babylonjs/core/Lights/light';
import { PointLight } from '@babylonjs/core/Lights/pointLight';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Particle } from '@babylonjs/core/Particles/particle';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
// Side effect: registers the particle effect factory on the engine (tree-shaken Babylon).
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Particles/particleSystemComponent';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../../core/lifecycle.ts';
import { IMPACT_PERFORMANCE_CONFIG, IMPACT_PROFILES } from '../../core/navalImpactRegistry.ts';
import { clamp } from '../../simulation/math.ts';
import type { ShipClass } from '../../simulation/types.ts';
import type { CameraShakeProfile } from '../cameraRig.ts';
import type { LightingConfig } from '../lighting.ts';
import type { Ocean } from '../ocean.ts';
import type { QualityProfile } from '../quality.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from '../waves.ts';
import {
  ImpactEffects,
  type SurfaceImpactOptions,
  type UnderwaterExplosionOptions,
  type WaterColumnOptions,
} from './impactEffects.ts';
import type { ImpactTextureCategoryStatus } from './impactTextureLoader.ts';
import {
  NAVAL_FX_CONFIG,
  NAVAL_FX_LAYERS,
  ballisticLandingS,
  createFoamPatchShape,
  explosionFoamAt,
  flashEnvelope,
  navalLodScale,
  plumeFallS,
  resolveExplosionProfile,
  shockRingStrength,
  type FoamPatchShape,
  type NavalFxLayer,
  type VisualDestructionTier,
} from './navalFxConfig.ts';
import {
  blastSmokeAtlas,
  bubbleAtlas,
  cloudAtlas,
  debrisAtlas,
  emberAtlas,
  flameAtlas,
  sprayAtlas,
  type TextureData,
} from './navalTextures.ts';
import type { ShipClassProfile } from './shipProfiles.ts';
import {
  PLUME_SHELL_CORE,
  PLUME_SHELL_CURTAIN,
  PLUME_SHELL_DOME,
  PLUME_SHELL_JET,
  PLUME_SHELL_VAPOR,
  WaterPlumes,
} from './waterPlume.ts';

/** Sound cues raised by naval effects, positioned in world space (consumed by app audio). */
export type NavalSoundKind =
  | 'explosion'
  | 'explosionRumble'
  | 'explosionMetal'
  | 'waterDisplacement'
  | 'waterFall'
  | 'splash'
  | 'creak'
  | 'hullBreak'
  | 'debrisHit'
  | 'plunge'
  | 'steam'
  | 'torpedoDoorOpen'
  | 'torpedoDoorClose'
  | 'torpedoLaunch'
  | 'gunFire'
  | 'deckGunFire'
  | 'deckGunReloadOpen'
  | 'deckGunReloadLock'
  | 'deckGunDeploy'
  | 'deckGunDryClick'
  | 'shellSplash'
  | 'shellHit'
  | 'shellHitSuperstructure'
  | 'impactHullLight'
  | 'impactHullHeavy'
  | 'impactDeck'
  | 'impactWater'
  | 'impactNearMiss'
  | 'impactUnderwater'
  | 'collisionImpact'
  | 'collisionScrape'
  | 'collisionGroan';
export type NavalSoundSink = (
  kind: NavalSoundKind,
  x: number,
  y: number,
  z: number,
  intensity: number,
  shipClass?: ShipClass,
  caliberMm?: number,
) => void;

/** Strongest persistent fire and escaping-air sources (levels in [0, 1], world positions). */
export interface NavalAmbience {
  fire: number;
  fireX: number;
  fireY: number;
  fireZ: number;
  bubbles: number;
  bubblesX: number;
  bubblesY: number;
  bubblesZ: number;
}

export interface ExplosionOptions {
  readonly x: number;
  readonly z: number;
  /** Detonation depth below the surface, metres (bubbles start there). */
  readonly depthM: number;
  /** Unit vector pointing away from the struck hull (column lean, spray bias). */
  readonly outX: number;
  readonly outZ: number;
  /** Height of the hull breach above the water, metres (fire, smoke and debris origin). */
  readonly hullY: number;
  /** Exact 3D collision world Y (used for flash/spark/shard origin when provided). */
  readonly worldY?: number;
  /** Target vessel design draught, metres (modulates under-keel vs waterline plume physics). */
  readonly draughtM?: number;
  /** Recorded damage gravity multiplier in [0.4, 1.8] (scales flash, shards, smoke & plume). */
  readonly severity?: number;
  readonly scale: number;
  readonly seed: number;
  readonly debris: number;
  readonly oily: boolean;
  /** Blast against a submerged wreck: a low dome and a bubble boil instead of a column. */
  readonly deep?: boolean;
}

const MAX_DAMAGE_POINTS = 6;
/** Funnels per ship emitter (queue index packs ship * MAX_FUNNELS + funnel into one byte). */
export const MAX_FUNNELS = 4;
const PARTICLE_STEP_S = 1 / 60;
const SOUND_QUEUE = 32;
const QUEUE_SLOTS = 96;
const GRAVITY = 9.81;

// Spawn source kinds.
const K_EXPLOSION = 0;
const K_SPLASH = 1;
const K_SHIP = 2;
const K_STEAM = 3;
const K_PLUNGE = 4;
const K_BURST = 5;
const K_FUNNEL = 6;
const MAX_BURSTS = 12;

export type StructuralBurstKind =
  'crack' | 'snap' | 'boilerSteam' | 'plumeMist' | 'kgunPuff' | 'hullContact' | 'engineSmoke';

interface StructuralBurst {
  active: boolean;
  x: number;
  y: number;
  z: number;
  kind: StructuralBurstKind;
  intensity: number;
}

/** Per-system spawn queue: which source the next emitted particle belongs to. */
class SpawnQueue {
  readonly #kind = new Uint8Array(QUEUE_SLOTS);
  readonly #index = new Uint8Array(QUEUE_SLOTS);
  readonly #count = new Uint16Array(QUEUE_SLOTS);
  #len = 0;
  #head = 0;
  total = 0;
  /** Index of the source popped last (valid after `next()`). */
  index = 0;

  clear(): void {
    this.#len = 0;
    this.#head = 0;
    this.total = 0;
  }

  push(kind: number, index: number, count: number): void {
    const n = Math.floor(count);
    if (n <= 0 || this.#len >= QUEUE_SLOTS) return;
    this.#kind[this.#len] = kind;
    this.#index[this.#len] = index;
    this.#count[this.#len] = Math.min(n, 65535);
    this.#len++;
    this.total += n;
  }

  /** Kind of the next queued particle (sets `index`), or -1 when empty. */
  next(): number {
    while (this.#head < this.#len && this.#count[this.#head] === 0) this.#head++;
    if (this.#head >= this.#len) return -1;
    this.#count[this.#head] = (this.#count[this.#head] ?? 1) - 1;
    this.index = this.#index[this.#head] ?? 0;
    return this.#kind[this.#head] ?? -1;
  }
}

/** Never receives work: stands in for a system without a queue. */
const IDLE_QUEUE = new SpawnQueue();

interface Explosion {
  active: boolean;
  serial: number;
  x: number;
  z: number;
  y: number;
  hullY: number;
  impactY: number;
  depthM: number;
  draughtM: number;
  severity: number;
  outX: number;
  outZ: number;
  scale: number;
  seed: number;
  oily: boolean;
  deep: boolean;
  debris: number;
  ageS: number;
  lod: number;
  /** Resolved depth/ship/severity layer multipliers. */
  plumeHeightScale: number;
  plumeRadiusScale: number;
  vaporRingScale: number;
  flashScale: number;
  fireballScale: number;
  smokeScale: number;
  fragmentScale: number;
  underwaterShockScale: number;
  bubbleScale: number;
  /** Emitted so far per layer. */
  spray: number;
  curtain: number;
  mist: number;
  smoke: number;
  fire: number;
  embers: number;
  debrisDone: number;
  bubbles: number;
  metalCue: boolean;
  debrisCue: boolean;
  displacementCue: boolean;
  fallCue: boolean;
}

/** Scheduled secondary splash. `atS` = -1 free, -2 fired this frame (data still in use). */
interface Splash {
  atS: number;
  x: number;
  z: number;
  size: number;
}

/** Ocean foam/ripple/displacement patch. Explosion foam ages on its own and outlives its explosion. */
interface FoamSlot {
  owner: 'free' | 'explosion' | 'ship';
  x: number;
  z: number;
  cosH: number;
  sinH: number;
  aspect: number;
  ring: number;
  turbulence: number;
  seed: number;
  ageS: number;
  scale: number;
  readonly shape: FoamPatchShape;
}

/**
 * Per-ship emitter handed to a ship view. The view writes its root world matrix, damage
 * points (model space) and the sinking controller's intensities every frame; NavalEffects
 * turns them into smoke, fire, steam, bubbles, hull foam and sound cues.
 */
export class ShipEffectsEmitter {
  readonly world = Matrix.Identity();
  profile: ShipClassProfile;
  /** Normalized intensities in [0, 1] (from the sinking controller). */
  smoke = 0;
  fire = 0;
  bubbles = 0;
  foam = 0;
  /** Hull foam ellipse centre and heading (radians). */
  foamX = 0;
  foamZ = 0;
  headingRad = 0;
  /** Monotonic counters from the sinking controller. */
  creaks = 0;
  plunges = 0;
  readonly points = new Float32Array(MAX_DAMAGE_POINTS * 3);
  pointCount = 0;
  /** Per-point intensity multiplier in [0, 1] (section fire level; 1 for impact points). */
  readonly pointLevel = new Float32Array(MAX_DAMAGE_POINTS).fill(1);
  /** Which body a point rides on: 0 = `world`, 1 = `worldB` (detached half after a break). */
  readonly pointBody = new Uint8Array(MAX_DAMAGE_POINTS);
  /** World matrix of the second hull body once the ship has broken in two. */
  readonly worldB = Matrix.Identity();
  /** Funnel mouths (model space), their body, exhaust level and soot (0 haze -> 1 black). */
  readonly funnels = new Float32Array(MAX_FUNNELS * 3);
  readonly funnelBody = new Uint8Array(MAX_FUNNELS);
  readonly funnelExhaust = new Float32Array(MAX_FUNNELS);
  readonly funnelSoot = new Float32Array(MAX_FUNNELS);
  funnelCount = 0;
  /** Funnel mouth radius, metres (puffs scatter over part of it). */
  funnelRadiusM = 1;
  /** Ship velocity in world space, m/s (exhaust inherits part of it). */
  velX = 0;
  velZ = 0;

  // Owned by NavalEffects.
  active = true;
  visualTier: VisualDestructionTier = 'intact';
  readonly worldPoints = new Float32Array(MAX_DAMAGE_POINTS * 3);
  readonly above = new Uint8Array(MAX_DAMAGE_POINTS);
  readonly burning = new Uint8Array(MAX_DAMAGE_POINTS);
  /** Continuous above-waterline fire survival factor in [0, 1] for smooth submersion quenching. */
  readonly pointClearance = new Float32Array(MAX_DAMAGE_POINTS);
  aboveCount = 0;
  smokeCarry = 0;
  fireCarry = 0;
  emberCarry = 0;
  quenchSteamCarry = 0;
  bubbleCarry = 0;
  seenCreaks = 0;
  seenPlunges = 0;
  steamPoint = 0;
  foamSlot = -1;
  readonly funnelCarry = new Float32Array(MAX_FUNNELS);
  readonly funnelWorld = new Float32Array(MAX_FUNNELS * 3);
  readonly funnelAbove = new Uint8Array(MAX_FUNNELS);
  #nextPoint = 0;

  constructor(profile: ShipClassProfile) {
    this.profile = profile;
  }

  /** Adds a fire/smoke source (model space); the oldest one is replaced when full. */
  addDamagePoint(localX: number, localY: number, localZ: number, level = 1, body = 0): void {
    const i = this.#nextPoint % MAX_DAMAGE_POINTS;
    this.#nextPoint++;
    this.points[i * 3] = localX;
    this.points[i * 3 + 1] = localY;
    this.points[i * 3 + 2] = localZ;
    this.pointLevel[i] = clamp(level, 0, 1);
    this.pointBody[i] = body;
    this.pointCount = Math.min(MAX_DAMAGE_POINTS, this.pointCount + 1);
  }

  /**
   * Restarts the point list for a view that rebuilds its sources every frame in a stable
   * order (section fires): indices keep their above/burning history.
   */
  beginPoints(): void {
    this.pointCount = 0;
    this.#nextPoint = 0;
  }

  /** Sets the funnel mouths (model space) and their mouth radius. */
  setFunnels(mouths: readonly (readonly [number, number, number])[], radiusM: number): void {
    const n = Math.min(MAX_FUNNELS, mouths.length);
    for (let i = 0; i < n; i++) {
      const m = mouths[i]!;
      this.funnels[i * 3] = m[0];
      this.funnels[i * 3 + 1] = m[1];
      this.funnels[i * 3 + 2] = m[2];
      this.funnelBody[i] = 0;
      this.funnelExhaust[i] = 0;
      this.funnelSoot[i] = 0;
    }
    this.funnelCount = n;
    this.funnelRadiusM = Math.max(0.2, radiusM);
  }

  /** Forgets damage points and counters (dev reset of a vessel). */
  resetDamage(): void {
    this.pointCount = 0;
    this.#nextPoint = 0;
    this.smoke = this.fire = this.bubbles = this.foam = 0;
    this.creaks = this.plunges = this.seenCreaks = this.seenPlunges = 0;
    this.smokeCarry =
      this.fireCarry =
      this.emberCarry =
      this.quenchSteamCarry =
      this.bubbleCarry =
        0;
    this.visualTier = 'intact';
    this.above.fill(0);
    this.burning.fill(0);
    this.pointClearance.fill(0);
    this.pointLevel.fill(1);
    this.pointBody.fill(0);
    this.funnelCarry.fill(0);
    this.funnelSoot.fill(0);
    this.funnelBody.fill(0);
    this.worldB.copyFrom(this.world);
  }
}

/**
 * Layered naval explosion, smoke, fire, steam, bubble and foam effects for one scene.
 *
 * Everything is pooled and created once: seven CPU particle systems with fixed capacities
 * (budgets), a thin-instanced water-column mesh, one flash light and a foam/ripple table fed
 * to the ocean shader. Sources (explosions, splashes, ship emitters) queue particle counts per
 * frame; the systems' spawn functions pull from those queues. Effects live in world space,
 * so camera switches never reset or duplicate them. Effects render in rendering group 1 on
 * top of the ocean while keeping the scene depth, so hulls and the sea surface still occlude.
 */
export class NavalEffects implements Disposable {
  readonly #scene: Scene;
  readonly #ocean: Ocean;
  readonly #waves: readonly WaveComponent[];
  readonly #cfg = NAVAL_FX_CONFIG;
  readonly #systems: ParticleSystem[] = [];
  readonly #textures: Texture[] = [];
  readonly #spray: ParticleSystem;
  readonly #mist: ParticleSystem;
  readonly #smoke: ParticleSystem;
  readonly #oilSmoke: ParticleSystem;
  readonly #fire: ParticleSystem;
  readonly #embers: ParticleSystem;
  readonly #bubbles: ParticleSystem;
  readonly #debris: ParticleSystem;
  readonly #funnelSmoke: ParticleSystem;
  readonly #queues = new Map<ParticleSystem, SpawnQueue>();
  readonly ambience: NavalAmbience = {
    fire: 0,
    fireX: 0,
    fireY: 0,
    fireZ: 0,
    bubbles: 0,
    bubblesX: 0,
    bubblesY: 0,
    bubblesZ: 0,
  };
  readonly #plumes: WaterPlumes;
  readonly #impacts: ImpactEffects;
  readonly #flash: PointLight;
  readonly #fireLight: PointLight;
  readonly #oceanFires: number[];
  readonly #explosions: Explosion[] = [];
  readonly #splashes: Splash[] = [];
  readonly #bursts: StructuralBurst[] = [];
  readonly #ships: ShipEffectsEmitter[] = [];
  readonly #foam: FoamSlot[] = [];
  readonly #foamA: number[];
  readonly #foamB: number[];
  readonly #foamC: number[];
  readonly #foamD: number[];
  readonly #layers: Record<NavalFxLayer, boolean> = {
    plume: true,
    spray: true,
    mist: true,
    smoke: true,
    fire: true,
    bubbles: true,
    debris: true,
    ocean: true,
  };
  readonly #soundKinds: NavalSoundKind[] = [];
  readonly #soundData = new Float32Array(SOUND_QUEUE * 4);
  readonly #tmp = new Vector3();
  // Lighting-dependent particle tints (mutated in place; gradients keep references).
  readonly #waterTint = [new Color4(), new Color4(), new Color4()];
  readonly #mistTint = [new Color4(), new Color4(), new Color4(), new Color4()];
  readonly #smokeTint = [new Color4(), new Color4(), new Color4(), new Color4()];
  readonly #oilTint = [new Color4(), new Color4(), new Color4(), new Color4()];
  readonly #funnelTint = [new Color4(), new Color4(), new Color4(), new Color4()];
  readonly #bubbleTint = [new Color4(), new Color4(), new Color4()];
  readonly #debrisTint = [new Color4(), new Color4(), new Color4()];
  #soundCount = 0;
  #serial = 0;
  #clockS = 0;
  #splashCursor = 0;
  #sprayCounter = 0;
  #lastSplashCueS = -1;
  #quality = 1;
  #lodDistanceScale = 1;
  #opticMagnification = 1;
  #hasCameraForward = false;
  #camFwdX = 0;
  #camFwdY = 0;
  #camFwdZ = 1;
  #cameraX = 0;
  #cameraY = 0;
  #cameraZ = 0;
  #timeS = 0;
  #fireLightingBoost = 1;
  #flashExplosion = -1;
  #impactLightActive = false;
  #pendingShock = 0;
  #pendingShockProfile: CameraShakeProfile = 'blast';
  #disposed = false;

  constructor(
    scene: Scene,
    ocean: Ocean,
    profile: QualityProfile,
    lighting: LightingConfig,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
  ) {
    this.#scene = scene;
    this.#ocean = ocean;
    this.#waves = waves;
    const cfg = this.#cfg;
    // Group 1 draws after the ocean but keeps its depth: effects sit on the water correctly.
    scene.setRenderingAutoClearDepthStencil(1, false, false, false);

    const cloud = this.#texture(scene, 'navalCloudAtlas', cloudAtlas());
    const blastSmoke = this.#texture(scene, 'navalBlastSmokeAtlas', blastSmokeAtlas());
    const spray = this.#texture(scene, 'navalSprayAtlas', sprayAtlas());
    const flame = this.#texture(scene, 'navalFlameAtlas', flameAtlas());
    const ember = this.#texture(scene, 'shipEmberAtlas', emberAtlas());
    const bubble = this.#texture(scene, 'navalBubbleAtlas', bubbleAtlas());
    const debris = this.#texture(scene, 'navalDebrisAtlas', debrisAtlas());

    const gWater = GRAVITY * cfg.waterGravityScale;
    this.#spray = this.#system(scene, 'navalSpray', cfg.capacity.spray, spray, 128);
    this.#spray.gravity.set(0, -gWater, 0);
    this.#spray.minAngularSpeed = -1.3;
    this.#spray.maxAngularSpeed = 1.3;
    this.#spray.addSizeGradient(0, 1.4, 2.2);
    this.#spray.addSizeGradient(0.35, 2.4, 3.4);
    this.#spray.addSizeGradient(1, 3.2, 4.6);
    this.#fade(this.#spray, this.#waterTint, [0, 0.82, 1], [0.85, 0.7, 0]);
    this.#spray.startPositionFunction = this.#spawnSpray;

    this.#mist = this.#system(scene, 'navalMist', cfg.capacity.mist, cloud, 128);
    this.#mist.gravity.set(cfg.windXMps * 0.14, -0.25, cfg.windZMps * 0.14);
    this.#mist.minAngularSpeed = -0.28;
    this.#mist.maxAngularSpeed = 0.28;
    this.#mist.addDragGradient(0, 0.12);
    this.#mist.addDragGradient(0.45, 0.36);
    this.#mist.addDragGradient(1, 0.56);
    this.#mist.addSizeGradient(0, 2.8, 4.6);
    this.#mist.addSizeGradient(0.28, 7.2, 10.5);
    this.#mist.addSizeGradient(1, 15.5, 23);
    this.#fade(this.#mist, this.#mistTint, [0, 0.12, 0.55, 1], [0, 0.44, 0.24, 0]);
    this.#mist.startPositionFunction = this.#spawnMist;

    // Convective billowing blast & ship-fire smoke: high-detail turbulent atlas + aerodynamic drag
    // so rising plumes curl smoothly downwind instead of forming rigid dotted columns.
    this.#smoke = this.#system(scene, 'navalSmoke', cfg.capacity.smoke, blastSmoke, 128);
    this.#oilSmoke = this.#system(scene, 'navalOilSmoke', cfg.capacity.oilSmoke, blastSmoke, 128);
    for (const [system, tint] of [
      [this.#smoke, this.#smokeTint],
      [this.#oilSmoke, this.#oilTint],
    ] as const) {
      system.gravity.set(cfg.windXMps * 0.16, 0.28, cfg.windZMps * 0.16);
      system.minAngularSpeed = -0.22;
      system.maxAngularSpeed = 0.22;
      system.addDragGradient(0, 0.08);
      system.addDragGradient(0.35, 0.32);
      system.addDragGradient(1, 0.56);
      system.addSizeGradient(0, 0.75, 1.15);
      system.addSizeGradient(0.28, 2.4, 3.3);
      system.addSizeGradient(1, 5.4, 7.2);
      this.#fade(system, tint, [0, 0.07, 0.48, 1], [0, 0.86, 0.58, 0]);
      system.startPositionFunction = this.#spawnSmoke;
    }

    // Normal steaming exhaust: thin, light haze that billows out of the funnel mouths.
    this.#funnelSmoke = this.#system(
      scene,
      'navalFunnelSmoke',
      cfg.capacity.funnelSmoke,
      cloud,
      128,
    );
    this.#funnelSmoke.gravity.set(cfg.windXMps * 0.14, 0.08, cfg.windZMps * 0.14);
    this.#funnelSmoke.minAngularSpeed = -0.22;
    this.#funnelSmoke.maxAngularSpeed = 0.22;
    this.#funnelSmoke.addDragGradient(0, 0.08);
    this.#funnelSmoke.addDragGradient(0.45, 0.34);
    this.#funnelSmoke.addDragGradient(1, 0.54);
    this.#funnelSmoke.addSizeGradient(0, 0.55, 0.78);
    this.#funnelSmoke.addSizeGradient(0.22, 1.4, 1.9);
    this.#funnelSmoke.addSizeGradient(1, 3.8, 5.1);
    this.#fade(this.#funnelSmoke, this.#funnelTint, [0, 0.05, 0.4, 1], [0, 0.46, 0.3, 0]);
    this.#funnelSmoke.startPositionFunction = this.#spawnSmoke;

    // Multi-layered incandescent flames: bright white-yellow core decaying through rich orange to ember-red.
    this.#fire = this.#system(scene, 'navalFire', cfg.capacity.fire, flame, 128);
    this.#fire.blendMode = ParticleSystem.BLENDMODE_ADD;
    this.#fire.billboardMode = ParticleSystem.BILLBOARDMODE_ALL;
    this.#fire.gravity.set(cfg.windXMps * 0.18, 2.2, cfg.windZMps * 0.18);
    this.#fire.minAngularSpeed = -1.15;
    this.#fire.maxAngularSpeed = 1.15;
    this.#fire.addDragGradient(0, 0.1);
    this.#fire.addDragGradient(0.5, 0.35);
    this.#fire.addDragGradient(1, 0.58);
    this.#fire.addSizeGradient(0, 0.65, 1.05);
    this.#fire.addSizeGradient(0.22, 1.25, 1.75);
    this.#fire.addSizeGradient(0.68, 0.92, 1.25);
    this.#fire.addSizeGradient(1, 0.28, 0.48);
    this.#fire.addColorGradient(0, new Color4(1, 0.99, 0.9, 0.35));
    this.#fire.addColorGradient(0.09, new Color4(1, 0.95, 0.72, 1));
    this.#fire.addColorGradient(0.28, new Color4(1, 0.62, 0.16, 0.95));
    this.#fire.addColorGradient(0.62, new Color4(0.92, 0.24, 0.03, 0.68));
    this.#fire.addColorGradient(1, new Color4(0.2, 0.03, 0.01, 0));
    this.#fire.startPositionFunction = this.#spawnFire;

    // Rising glowing cinders and incandescent sparks drifting from burning breaches and deck fires.
    // Named `shipFireEmbers` (outside the 8 core `naval*` systems) and disposed cleanly with the scene.
    this.#embers = this.#system(scene, 'shipFireEmbers', cfg.capacity.embers, ember, 64);
    this.#embers.blendMode = ParticleSystem.BLENDMODE_ADD;
    this.#embers.billboardMode = ParticleSystem.BILLBOARDMODE_ALL;
    this.#embers.gravity.set(cfg.windXMps * 0.32, 0.85, cfg.windZMps * 0.32);
    this.#embers.minAngularSpeed = -3.8;
    this.#embers.maxAngularSpeed = 3.8;
    this.#embers.addDragGradient(0, 0.12);
    this.#embers.addDragGradient(0.5, 0.38);
    this.#embers.addDragGradient(1, 0.62);
    this.#embers.addSizeGradient(0, 0.14, 0.34);
    this.#embers.addSizeGradient(0.5, 0.12, 0.28);
    this.#embers.addSizeGradient(1, 0.04, 0.1);
    this.#embers.addColorGradient(0, new Color4(1, 0.98, 0.84, 1));
    this.#embers.addColorGradient(0.32, new Color4(1, 0.68, 0.18, 0.95));
    this.#embers.addColorGradient(0.75, new Color4(0.95, 0.26, 0.04, 0.62));
    this.#embers.addColorGradient(1, new Color4(0.24, 0.04, 0.01, 0));
    this.#embers.startPositionFunction = this.#spawnEmber;

    this.#bubbles = this.#system(scene, 'navalBubbles', cfg.capacity.bubbles, bubble, 32);
    this.#bubbles.addSizeGradient(0, 0.7, 1);
    this.#bubbles.addSizeGradient(1, 1.1, 1.5);
    this.#fade(this.#bubbles, this.#bubbleTint, [0, 0.1, 1], [0, 0.75, 0.6]);
    this.#bubbles.startPositionFunction = this.#spawnBubble;

    this.#debris = this.#system(scene, 'navalDebris', cfg.capacity.debris, debris, 32);
    this.#debris.gravity.set(0, -GRAVITY, 0);
    this.#debris.minAngularSpeed = -9;
    this.#debris.maxAngularSpeed = 9;
    this.#debris.addSizeGradient(0, 0.25, 0.85);
    this.#fade(this.#debris, this.#debrisTint, [0, 0.9, 1], [1, 1, 0]);
    this.#debris.startPositionFunction = this.#spawnDebris;

    // Thin-instanced volumetric elements shared across torpedo blasts, shell columns & depth charges.
    const plumeCapacity =
      cfg.maxExplosions * 11 +
      IMPACT_PERFORMANCE_CONFIG.maxWaterColumns * 7 +
      IMPACT_PERFORMANCE_CONFIG.maxUnderwaterExplosions * 11;
    this.#plumes = new WaterPlumes(scene, plumeCapacity, lighting);
    this.#impacts = new ImpactEffects(
      scene,
      {
        pushPlume: (x, y, z, ageS, apexM, radiusM, seed, shell, flash, leanX, leanZ) => {
          if (this.#layers.plume) {
            this.#plumes.push(x, y, z, ageS, apexM, radiusM, seed, shell, flash, leanX, leanZ);
          }
        },
        claimOceanFoam: (x, z, scale, seed) => {
          const foamSlot = this.#claimFoam('explosion');
          const f = this.#foam[foamSlot];
          if (f) {
            f.x = x;
            f.z = z;
            f.cosH = 1;
            f.sinH = 0;
            f.aspect = 1;
            f.turbulence = 1;
            f.seed = seed;
            f.ageS = 0;
            f.scale = scale;
          }
        },
        scheduleSplash: (x, z, delayS, size) => this.#scheduleSplash(x, z, delayS, size),
        setOceanFlash: (x, y, z, intensity) => this.#ocean.setNavalFlash(x, y, z, intensity),
        setDynamicLight: (x, y, z, intensity, rangeM, r, g, b) => {
          this.#impactLightActive = intensity > 0.01;
          if (!this.#impactLightActive) {
            if (this.#flashExplosion < 0) this.#flash.intensity = 0;
            return;
          }
          if (this.#flashExplosion < 0 || intensity >= this.#flash.intensity) {
            this.#flash.position.set(x, y, z);
            this.#flash.range = rangeM;
            this.#flash.diffuse.set(r, g, b);
            this.#flash.specular.set(
              Math.min(1, r + 0.1),
              Math.min(1, g + 0.1),
              Math.min(1, b + 0.12),
            );
            this.#flash.intensity = intensity;
          }
        },
        emitMist: (x, y, z, count, scale) => {
          if (!this.#layers.mist || count <= 0) return;
          const slot = this.#bursts.find((b) => !b.active);
          if (!slot) return;
          slot.active = true;
          slot.x = x;
          slot.y = y;
          slot.z = z;
          slot.kind = 'plumeMist';
          // Negative intensity marks this slot as emitted-this-frame so it clears cleanly next frame.
          slot.intensity = -clamp(scale, 0.3, 1.5);
          const idx = this.#bursts.indexOf(slot);
          if (idx >= 0) {
            this.#queue(this.#mist).push(K_BURST, idx, Math.min(24, count));
          }
        },
        emitAudioCue: (kind, x, y, z, intensity) => {
          this.#cue(kind, x, y, z, intensity);
        },
      },
      { flame, smoke: blastSmoke, spray, bubble },
      profile,
      lighting,
      waves,
    );

    const flash = new PointLight('navalFlash', Vector3.Zero(), scene);
    flash.falloffType = Light.FALLOFF_STANDARD;
    flash.range = cfg.flashRangeM;
    flash.diffuse = new Color3(1, 0.72, 0.38);
    flash.specular = new Color3(1, 0.8, 0.5);
    // Always enabled (intensity 0 when idle) so lit materials never recompile mid-battle.
    flash.intensity = 0;
    this.#flash = flash;

    // Second prewarmed dynamic point light dedicated to persistent ship fires (strict cap: 2 total).
    const fireLight = new PointLight('shipFireLight', Vector3.Zero(), scene);
    fireLight.falloffType = Light.FALLOFF_STANDARD;
    fireLight.range = cfg.fireLightRangeM;
    fireLight.diffuse = new Color3(1, 0.44, 0.12);
    fireLight.specular = new Color3(1, 0.56, 0.22);
    fireLight.intensity = 0;
    this.#fireLight = fireLight;

    this.#oceanFires = Array.from({ length: cfg.maxOceanFireLights * 4 }, () => 0);
    ocean.bindNavalFireLights(this.#oceanFires);

    for (let i = 0; i < cfg.maxExplosions; i++) this.#explosions.push(createExplosion());
    for (let i = 0; i < cfg.maxSplashes; i++) this.#splashes.push({ atS: -1, x: 0, z: 0, size: 0 });
    for (let i = 0; i < MAX_BURSTS; i++) {
      this.#bursts.push({ active: false, x: 0, y: 0, z: 0, kind: 'crack', intensity: 1 });
    }
    for (let i = 0; i < cfg.maxFoamPatches; i++) {
      this.#foam.push({
        owner: 'free',
        x: 0,
        z: 0,
        cosH: 1,
        sinH: 0,
        aspect: 1,
        ring: 0,
        turbulence: 0,
        seed: i * 1.37 + 0.5,
        ageS: 0,
        scale: 1,
        shape: createFoamPatchShape(),
      });
    }
    this.#foamA = Array.from({ length: cfg.maxFoamPatches * 4 }, () => 0);
    this.#foamB = Array.from({ length: cfg.maxFoamPatches * 4 }, () => 0);
    this.#foamC = Array.from({ length: cfg.maxFoamPatches * 4 }, () => 0);
    this.#foamD = Array.from({ length: cfg.maxFoamPatches * 4 }, () => 0);
    ocean.bindNavalPatches(this.#foamA, this.#foamB, this.#foamC, this.#foamD);
    for (let i = 0; i < SOUND_QUEUE; i++) this.#soundKinds.push('splash');

    this.setQuality(profile);
    this.applyLighting(lighting);
  }

  get activeExplosions(): number {
    let n = 0;
    for (const ex of this.#explosions) if (ex.active) n++;
    return n;
  }

  get activeParticles(): number {
    let n = this.#impacts.activeParticles;
    for (const system of this.#systems) n += system.getActiveCount();
    return n;
  }

  get activeSurfaceImpacts(): number {
    return this.#impacts.activeSurfaceImpacts;
  }

  get activeWaterColumns(): number {
    return this.#impacts.activeWaterColumns;
  }

  get activeUnderwaterExplosions(): number {
    return this.#impacts.activeUnderwaterExplosions;
  }

  get activeMetalFragments(): number {
    return this.#impacts.activeMetalFragments;
  }

  /** Diagnostic overview of Phase 2 impact visual texture categories. */
  impactTextureStatus(): readonly ImpactTextureCategoryStatus[] {
    return this.#impacts.textureStatus();
  }

  /** Column instances drawn this frame (core, base dome, branching jets & outer curtain). */
  get plumeInstances(): number {
    return this.#plumes.count;
  }

  /** Enables or disables an individual naval VFX layer (dev sandbox inspection). */
  setLayerEnabled(layer: NavalFxLayer, enabled: boolean): void {
    this.#layers[layer] = enabled;
  }

  isLayerEnabled(layer: NavalFxLayer): boolean {
    return this.#layers[layer];
  }

  resetLayers(): void {
    for (const layer of NAVAL_FX_LAYERS) this.#layers[layer] = true;
  }

  setQuality(profile: QualityProfile): void {
    this.#quality = profile.navalFxScale;
    this.#lodDistanceScale = profile.lodDistanceScale;
    this.#impacts.setQuality(profile);
  }

  applyLighting(lighting: LightingConfig): void {
    const foam = lighting.foamColor;
    const w = this.#waterTint;
    for (const c of w) c.set(foam.r * 0.95, foam.g * 0.97, foam.b, c.a);
    for (const c of this.#mistTint) c.set(foam.r * 0.92, foam.g * 0.94, foam.b * 0.97, c.a);
    const tone =
      lighting.id === 'night'
        ? 0.32
        : lighting.id === 'sunset'
          ? 0.8
          : lighting.id === 'overcast'
            ? 0.92
            : 1;
    const warm = lighting.id === 'sunset' ? 1.12 : 1;
    setGradientColors(this.#smokeTint, [
      [0.13 * tone * warm, 0.12 * tone, 0.11 * tone],
      [0.16 * tone * warm, 0.15 * tone, 0.14 * tone],
      [0.36 * tone * warm, 0.35 * tone, 0.34 * tone],
      [0.46 * tone * warm, 0.46 * tone, 0.46 * tone],
    ]);
    setGradientColors(this.#funnelTint, [
      [0.42 * tone * warm, 0.4 * tone, 0.37 * tone],
      [0.4 * tone * warm, 0.38 * tone, 0.36 * tone],
      [0.52 * tone * warm, 0.51 * tone, 0.5 * tone],
      [0.62 * tone * warm, 0.62 * tone, 0.62 * tone],
    ]);
    setGradientColors(this.#oilTint, [
      [0.04 * tone, 0.035 * tone, 0.03 * tone],
      [0.05 * tone, 0.045 * tone, 0.04 * tone],
      [0.1 * tone, 0.095 * tone, 0.09 * tone],
      [0.2 * tone, 0.2 * tone, 0.2 * tone],
    ]);
    const water = lighting.underwaterFog;
    for (const c of this.#bubbleTint) c.set(0.55 + water.r, 0.65 + water.g, 0.7 + water.b, c.a);
    const d = 0.1 * tone + 0.04;
    for (const c of this.#debrisTint) c.set(d, d * 0.95, d * 0.9, c.a);
    this.#fireLightingBoost =
      lighting.id === 'night' ? 1.5 : lighting.id === 'sunset' ? 1.15 : 0.72;
    this.#plumes.applyLighting(lighting);
    this.#impacts.applyLighting(lighting);
  }

  /** Registers a ship for persistent effects. */
  createShipEmitter(profile: ShipClassProfile): ShipEffectsEmitter {
    const emitter = new ShipEffectsEmitter(profile);
    if (this.#ships.length < 255) this.#ships.push(emitter);
    else emitter.active = false;
    return emitter;
  }

  releaseShipEmitter(emitter: ShipEffectsEmitter): void {
    emitter.active = false;
    if (emitter.foamSlot >= 0) this.#releaseFoam(emitter.foamSlot);
    emitter.foamSlot = -1;
    const i = this.#ships.indexOf(emitter);
    if (i >= 0) this.#ships.splice(i, 1);
  }

  /** Starts a layered explosion; the oldest one is recycled when the pool is full. */
  spawnExplosion(options: ExplosionOptions): void {
    if (this.#disposed) return;
    let slot = this.#explosions.find((ex) => !ex.active);
    if (!slot) {
      for (const ex of this.#explosions) if (!slot || ex.serial < slot.serial) slot = ex;
      if (!slot) return;
      this.#endExplosion(slot);
    }
    const ex = slot;
    ex.active = true;
    ex.serial = ++this.#serial;
    ex.x = options.x;
    ex.z = options.z;
    ex.y = sampleWaveHeight(options.x, options.z, this.#timeS, this.#waves);
    ex.hullY = Math.max(ex.y + 0.25, options.hullY);
    ex.impactY = options.worldY !== undefined ? options.worldY : options.hullY;
    ex.depthM = options.depthM;
    ex.draughtM = Math.max(2, options.draughtM ?? 5.5);
    ex.severity = clamp(options.severity ?? 1, 0.4, 1.8);
    const outLen = Math.hypot(options.outX, options.outZ) || 1;
    ex.outX = options.outX / outLen;
    ex.outZ = options.outZ / outLen;
    ex.scale = clamp(options.scale, 0.2, 3);
    ex.seed = (options.seed % 997) + 0.5;
    ex.oily = options.oily;
    ex.deep = options.deep ?? false;
    ex.debris = ex.deep ? 0 : options.debris;
    ex.ageS = 0;
    const profile = resolveExplosionProfile({
      depthM: ex.depthM,
      draughtM: ex.draughtM,
      scale: ex.scale,
      severity: ex.severity,
      oily: ex.oily,
      deep: ex.deep,
    });
    ex.plumeHeightScale = profile.plumeHeightScale;
    ex.plumeRadiusScale = profile.plumeRadiusScale;
    ex.vaporRingScale = profile.vaporRingScale;
    ex.flashScale = profile.flashScale;
    ex.fireballScale = profile.fireballScale;
    ex.smokeScale = profile.smokeScale;
    ex.fragmentScale = profile.fragmentScale;
    ex.underwaterShockScale = profile.underwaterShockScale;
    ex.bubbleScale = profile.bubbleScale;
    ex.spray =
      ex.curtain =
      ex.mist =
      ex.smoke =
      ex.fire =
      ex.embers =
      ex.debrisDone =
      ex.bubbles =
        0;
    ex.metalCue = false;
    ex.debrisCue = false;
    ex.displacementCue = false;
    ex.fallCue = false;
    ex.lod = navalLodScale(
      this.#distanceTo(ex.x, ex.y, ex.z),
      this.#lodDistanceScale,
      this.#cfg,
      this.#opticMagnification,
    );
    const foamSlot = this.#claimFoam('explosion');
    const f = this.#foam[foamSlot];
    if (f) {
      f.x = ex.x;
      f.z = ex.z;
      f.cosH = 1;
      f.sinH = 0;
      f.aspect = 1;
      f.turbulence = 1;
      f.seed = ex.seed;
      f.ageS = 0;
      f.scale = Math.max(0.35, ex.plumeRadiusScale * (ex.deep ? 0.6 : 1));
    }
    if (!ex.deep) {
      this.#flashExplosion = this.#explosions.indexOf(ex);
      // Reuse ImpactEffects' pooled 3D flash core, stretched steel sparks and 3D tumbling shards
      // right at the exact collision origin (zero duplicate systems).
      const burstY = Math.max(ex.y + 0.35, ex.impactY);
      this.#impacts.spawnDetonationBurst(
        ex.x + ex.outX * 0.45,
        burstY,
        ex.z + ex.outZ * 0.45,
        ex.outX,
        0.55,
        ex.outZ,
        this.#layers.fire ? 2.6 * profile.flashScale : 0,
        this.#layers.fire ? Math.round(62 * profile.fragmentScale) : 0,
        this.#layers.debris ? Math.round(24 * profile.fragmentScale) : 0,
        ex.severity,
        Math.round(ex.seed * 17),
      );
    }
    // Submerged detonation pressure wave: Fresnel underwater shock shell + cavitation cloud.
    if (profile.underwaterShockScale > 0.08 && this.#layers.bubbles) {
      this.#impacts.spawnUnderwaterShock(
        ex.x,
        Math.max(1.8, ex.depthM),
        ex.z,
        profile.underwaterShockScale,
        Math.round(ex.seed * 29),
      );
    }
    // Phase 1 audio: sharp impact transient + deep low-frequency cinematic rumble.
    const cueScale = (ex.deep ? 0.6 * ex.scale : ex.scale) * Math.sqrt(ex.severity);
    this.#cue('explosion', ex.x, ex.hullY, ex.z, cueScale);
    this.#cue('explosionRumble', ex.x, ex.y - Math.max(0.5, ex.depthM) * 0.5, ex.z, cueScale);
    const dist = this.#distanceTo(ex.x, ex.y, ex.z);
    // Distance-proportional blast shockwave: intense close-up, restrained rumble at combat range.
    const shock = (cueScale * 1.45) / (1 + Math.pow(dist / 85, 1.5));
    this.#pendingShock = Math.min(1.6, this.#pendingShock + shock);
    this.#pendingShockProfile = ex.deep ? 'underwater' : 'blast';
  }

  /**
   * Spawns a multi-phase direct shell/blast impact on a submarine, destroyer or merchant hull.
   * Reuses pooled stretched sparks, 3D tumbling steel shards, fireball, dark smoke & dynamic light.
   */
  spawnSurfaceImpact(options: SurfaceImpactOptions, emitAudio = true): void {
    if (this.#disposed) return;
    this.#impacts.spawnSurfaceImpact(options);
    const profile = IMPACT_PROFILES[options.profileId];
    const sev = clamp(options.severity ?? 1, 0.35, 1.6);
    if (emitAudio) {
      const sound: NavalSoundKind =
        options.profileId === 'shell-hull-light'
          ? 'impactHullLight'
          : options.profileId === 'shell-deck'
            ? 'impactDeck'
            : options.profileId === 'near-miss-water'
              ? 'impactNearMiss'
              : 'impactHullHeavy';
      this.#cue(sound, options.x, options.y, options.z, sev);
    }
    const dist = this.#distanceTo(options.x, options.y, options.z);
    const shock = (profile.cameraShake * sev) / (1 + Math.pow(dist / 78, 1.5));
    if (shock > 0.01) {
      this.#pendingShock = Math.min(1.5, this.#pendingShock + shock);
      this.#pendingShockProfile = 'impact';
    }
  }

  /**
   * Spawns a sculpted 3D volumetric shell water column with ragged falling droplets, gravity
   * collapse curtain, secondary splashes and ocean shader ripples/foam.
   */
  spawnWaterColumn(options: WaterColumnOptions, emitAudio = true): void {
    if (this.#disposed) return;
    this.#impacts.spawnWaterColumn(options);
    const profileId = options.profileId ?? 'shell-water';
    const profile = IMPACT_PROFILES[profileId];
    const scale = clamp(options.scale ?? 1, 0.45, 2.2);
    const seaY = sampleWaveHeight(options.x, options.z, this.#timeS, this.#waves);
    if (emitAudio) {
      this.#cue(
        profileId === 'near-miss-water' ? 'impactNearMiss' : 'impactWater',
        options.x,
        seaY,
        options.z,
        scale,
      );
    }
    const dist = this.#distanceTo(options.x, seaY, options.z);
    const shock = (profile.cameraShake * scale) / (1 + Math.pow(dist / 80, 1.5));
    if (shock > 0.01) {
      this.#pendingShock = Math.min(1.5, this.#pendingShock + shock);
      this.#pendingShockProfile = profileId === 'near-miss-water' ? 'impact' : 'blast';
    }
  }

  /**
   * Spawns an independent underwater explosion (depth charge / submerged detonation):
   * Fresnel pressure-wave distortion shell, 3D volumetric gas globe, bubble clouds,
   * cavitation turbulence, sediment & delayed depth-dependent surface column + mist + audio.
   */
  spawnUnderwaterExplosion(options: UnderwaterExplosionOptions, emitAudio = true): void {
    if (this.#disposed) return;
    this.#impacts.spawnUnderwaterExplosion(options);
    const profile = IMPACT_PROFILES['underwater-explosion'];
    const scale = clamp(options.scale ?? 1, 0.45, 2.0);
    const seaY = sampleWaveHeight(options.x, options.z, this.#timeS, this.#waves);
    const worldY = seaY - Math.max(3, options.depthM);
    if (emitAudio) {
      // Immediate submerged hydro-shock boom; surface eruption & water-fall audio fire cleanly
      // after `surfaceDelayS` when the column actually breaches and collapses.
      this.#cue('impactUnderwater', options.x, worldY, options.z, scale);
    }
    const dist = this.#distanceTo(options.x, worldY, options.z);
    const shock = (profile.cameraShake * scale) / (1 + Math.pow(dist / 95, 1.45));
    if (shock > 0.01) {
      this.#pendingShock = Math.min(1.6, this.#pendingShock + shock);
      this.#pendingShockProfile = 'underwater';
    }
  }

  /**
   * Emits world-space cavitation bubbles and turbulent wash around the player submarine's hull
   * after a nearby underwater detonation (visible in External & Free Roam cameras).
   */
  spawnHullBlastTurbulence(
    x: number,
    y: number,
    z: number,
    headingRad: number,
    intensity: number,
  ): void {
    if (this.#disposed) return;
    this.#impacts.spawnHullBlastTurbulence(x, y, z, headingRad, intensity);
  }

  /**
   * Spawns a crisp localized ocean water-entry disturbance (splash + compact expanding foam ring)
   * when a depth charge hits the sea surface before sinking.
   */
  spawnDepthChargeWaterEntry(x: number, z: number, size: number, seed: number): void {
    if (this.#disposed) return;
    const clampedSize = clamp(size, 0.35, 1.4);
    this.#scheduleSplash(x, z, 0, clampedSize);
    if (this.#layers.ocean) {
      const foamSlot = this.#claimFoam('explosion');
      const f = this.#foam[foamSlot];
      if (f) {
        f.x = x;
        f.z = z;
        f.cosH = 1;
        f.sinH = 0;
        f.aspect = 1;
        f.turbulence = 0.55;
        f.seed = seed;
        f.ageS = 0;
        f.scale = clamp(0.14 + clampedSize * 0.1, 0.14, 0.28);
      }
    }
  }

  /** Spawns a crisp mortar cordite puff when a destroyer K-gun thrower fires a depth charge. */
  spawnKgunPuff(x: number, y: number, z: number): void {
    if (this.#disposed) return;
    this.spawnStructuralBurst(x, y, z, 'kgunPuff', 0.85);
  }

  /** Last camera shake profile associated with `consumeShockImpulse()`. */
  get pendingShockProfile(): CameraShakeProfile {
    return this.#pendingShockProfile;
  }

  /** Consumes any newly queued blast shockwave impulse for camera shake (allocation-free). */
  consumeShockImpulse(): number {
    const s = this.#pendingShock;
    this.#pendingShock = 0;
    return s;
  }

  /** Immediately schedules an ocean splash (falling funnel, hatch, lifeboat or 3D debris). */
  spawnSplash(x: number, z: number, size: number): void {
    if (this.#disposed) return;
    this.#scheduleSplash(x, z, 0, clamp(size, 0.3, 2.6));
  }

  /** Queues a pooled structural breakup burst (hull crack/snap or flooding boiler steam). */
  spawnStructuralBurst(
    x: number,
    y: number,
    z: number,
    kind: StructuralBurstKind,
    intensity = 1,
  ): void {
    if (this.#disposed) return;
    const slot = this.#bursts.find((b) => !b.active);
    if (!slot) return;
    slot.active = true;
    slot.x = x;
    slot.y = y;
    slot.z = z;
    slot.kind = kind;
    slot.intensity = clamp(intensity, 0.3, 2);
  }

  /** Queues the sound of a hull contact; its visual effects are spawned separately. */
  cueContact(
    kind: 'collisionImpact' | 'collisionScrape' | 'collisionGroan',
    x: number,
    y: number,
    z: number,
    intensity: number,
  ): void {
    if (!this.#disposed) this.#cue(kind, x, y, z, intensity);
  }

  /** Sparks and torn plating of a hard hull contact, without flash, smoke or fire. */
  spawnHullFragments(x: number, y: number, z: number, intensity: number): void {
    if (this.#disposed || !this.#layers.debris) return;
    this.#impacts.spawnDetonationBurst(
      x,
      Math.max(0.4, y),
      z,
      0,
      1,
      0,
      0,
      Math.round(10 * intensity),
      Math.round(7 * intensity),
      Math.min(1, intensity),
      Math.round(Math.abs(x * 13 + z * 7) + 31),
    );
  }

  /** Releases every explosion, splash and particle (dev reset; ship emitters stay). */
  clear(): void {
    for (const ex of this.#explosions) if (ex.active) this.#endExplosion(ex);
    for (const s of this.#splashes) s.atS = -1;
    for (const b of this.#bursts) b.active = false;
    for (const system of this.#systems) system.reset();
    this.#impacts.clear();
    this.#flash.intensity = 0;
    this.#fireLight.intensity = 0;
    this.#oceanFires.fill(0);
    this.#flashExplosion = -1;
    this.#soundCount = 0;
  }

  /** Hands queued sound cues to `sink` (world positions) and empties the queue. */
  drainSounds(sink: NavalSoundSink): void {
    const d = this.#soundData;
    for (let i = 0; i < this.#soundCount; i++) {
      sink(
        this.#soundKinds[i] ?? 'splash',
        d[i * 4] ?? 0,
        d[i * 4 + 1] ?? 0,
        d[i * 4 + 2] ?? 0,
        d[i * 4 + 3] ?? 0,
      );
    }
    this.#soundCount = 0;
  }

  /** Per-frame update before `scene.render`. Allocation-free. */
  update(
    timeS: number,
    simDtS: number,
    cameraPos: Vector3,
    cameraForward?: Vector3,
    opticMagnification = 1,
    cameraUnderwater = false,
  ): void {
    if (this.#disposed) return;
    this.#timeS = timeS;
    this.#cameraX = cameraPos.x;
    this.#cameraY = cameraPos.y;
    this.#cameraZ = cameraPos.z;
    this.#opticMagnification = Math.max(1, opticMagnification);
    if (cameraForward) {
      const fLen = Math.hypot(cameraForward.x, cameraForward.y, cameraForward.z) || 1;
      this.#camFwdX = cameraForward.x / fLen;
      this.#camFwdY = cameraForward.y / fLen;
      this.#camFwdZ = cameraForward.z / fLen;
      this.#hasCameraForward = true;
    } else {
      this.#hasCameraForward = false;
    }
    const running = simDtS > 0;
    const step = running ? PARTICLE_STEP_S : 0;
    for (const system of this.#systems) system.updateSpeed = step;
    for (const queue of this.#queues.values()) queue.clear();
    for (const sp of this.#splashes) if (sp.atS === -2) sp.atS = -1;
    for (const b of this.#bursts)
      if (!b.active) continue;
      else if (b.intensity < 0) b.active = false;
    if (running) this.#clockS += simDtS;

    this.#plumes.begin();
    let flash = 0;
    for (let i = 0; i < this.#explosions.length; i++) {
      const ex = this.#explosions[i];
      if (!ex?.active) continue;
      if (running) ex.ageS += simDtS;
      if (ex.ageS >= this.#cfg.explosionLifeS * Math.sqrt(Math.max(0.4, ex.plumeHeightScale))) {
        this.#endExplosion(ex);
        continue;
      }
      ex.y = sampleWaveHeight(ex.x, ex.z, timeS, this.#waves);
      ex.lod = navalLodScale(
        this.#distanceTo(ex.x, ex.y, ex.z),
        this.#lodDistanceScale,
        this.#cfg,
        this.#opticMagnification,
      );
      if (running) this.#emitExplosion(ex, i);
      const glow = ex.deep ? 0 : flashEnvelope(ex.ageS) * Math.min(1.35, ex.flashScale);
      if (i === this.#flashExplosion) flash = glow;
      this.#pushPlume(ex, glow);
    }
    if (running) {
      this.#emitSplashes();
      this.#emitBursts();
      this.#emitShips(simDtS);
    } else {
      this.#updateShipFireLighting();
    }
    this.#updateFlash(flash);
    this.#impacts.update(timeS, simDtS, cameraPos, this.#plumes, this.#opticMagnification);
    this.#updateFoam(running ? simDtS : 0);
    for (const [system, queue] of this.#queues) system.manualEmitCount = queue.total;
    const scene = this.#scene;
    const waterLevel = sampleWaveHeight(cameraPos.x, cameraPos.z, timeS, this.#waves);
    this.#plumes.end(cameraPos, scene.fogColor, scene.fogDensity, waterLevel, cameraUnderwater);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#impacts.dispose();
    for (const system of this.#systems) system.dispose(false);
    for (const texture of this.#textures) texture.dispose();
    this.#systems.length = 0;
    this.#plumes.dispose();
    this.#flash.dispose();
    this.#fireLight.dispose();
    this.#oceanFires.fill(0);
    this.#ships.length = 0;
  }

  // --- emission ---------------------------------------------------------------------------

  #emitExplosion(ex: Explosion, index: number): void {
    const cfg = this.#cfg;
    const q = this.#quality * ex.lod;
    const s = ex.scale;
    const stretch = Math.sqrt(Math.max(0.35, ex.plumeHeightScale));
    const t = ex.ageS;
    const fall = plumeFallS(Math.max(0.25, ex.plumeHeightScale));

    // Phase 1-2 synchronized spatial audio: hull steel tear (+30 ms), flying debris (+60 ms)
    // & surging ocean water column (+80 ms).
    if (!ex.metalCue && t >= 0.03 && !ex.deep) {
      ex.metalCue = true;
      this.#cue('explosionMetal', ex.x, ex.hullY, ex.z, s * Math.sqrt(ex.severity) * 0.9);
    }
    if (!ex.debrisCue && t >= 0.06 && !ex.deep && ex.debris > 0) {
      ex.debrisCue = true;
      this.#cue('debrisHit', ex.x, ex.hullY, ex.z, Math.min(1.4, ex.fragmentScale * 0.85));
    }
    if (!ex.displacementCue && t >= 0.08) {
      ex.displacementCue = true;
      this.#cue(
        'waterDisplacement',
        ex.x,
        ex.y + 4,
        ex.z,
        ex.deep ? s * 0.55 : Math.max(0.45, ex.plumeHeightScale),
      );
    }

    // Phase 2: Dense thrown water clumps & high-speed fine spray erupting around the water column.
    if (this.#layers.spray) {
      const sprayTotal = cfg.sprayCount * ex.plumeHeightScale * q;
      const sprayT = clamp(t / (cfg.sprayBurstS * stretch), 0, 1);
      ex.spray = this.#queueUpTo(
        this.#spray,
        K_EXPLOSION,
        index,
        sprayTotal * (1 - (1 - sprayT) ** 2.2),
        ex.spray,
      );
      // Phase 3: Heavy gravity-driven falling water curtains peeling off crown & branching jets.
      const curtainT = clamp((t - fall * 0.24) / (fall * 0.62), 0, 1);
      ex.curtain = this.#queueUpTo(
        this.#spray,
        K_EXPLOSION + 8,
        index,
        sprayTotal * 0.62 * curtainT,
        ex.curtain,
      );
    }
    if (!ex.fallCue && t >= fall * 0.3 && !ex.deep) {
      ex.fallCue = true;
      this.#cue('waterFall', ex.x, ex.y + 6, ex.z, Math.max(0.4, ex.plumeHeightScale));
    }

    // Phase 2-4: Expanding vapor & pulverized sea-spray mist drifting downwind as the plume collapses.
    if (this.#layers.mist) {
      const mistT = clamp((t - 0.08) / (cfg.mistS * stretch), 0, 1);
      ex.mist = this.#queueUpTo(
        this.#mist,
        K_EXPLOSION,
        index,
        cfg.mistCount * ex.vaporRingScale * q * mistT,
        ex.mist,
      );
    }

    // Phase 5: Residual dark convective blast smoke venting from the torn hull breach.
    if (this.#layers.smoke && t >= cfg.smokeDelayS * stretch) {
      const smokeSystem = ex.oily ? this.#oilSmoke : this.#smoke;
      const smokeT = clamp((t - cfg.smokeDelayS * stretch) / (cfg.smokeS * stretch), 0, 1);
      ex.smoke = this.#queueUpTo(
        smokeSystem,
        K_EXPLOSION,
        index,
        cfg.smokeCount * ex.smokeScale * q * Math.sqrt(smokeT),
        ex.smoke,
      );
    }

    // Phase 1-2: Tight incandescent breach fireball (non-blob, modulated by depth & oil cargo).
    if (this.#layers.fire) {
      const fireT = clamp(t / (0.72 * stretch), 0, 1);
      ex.fire = this.#queueUpTo(
        this.#fire,
        K_EXPLOSION,
        index,
        cfg.fireCount * ex.fireballScale * q * (1 - (1 - fireT) ** 2.8),
        ex.fire,
      );
      const emberT = clamp(t / (0.45 * stretch), 0, 1);
      ex.embers = this.#queueUpTo(
        this.#embers,
        K_EXPLOSION,
        index,
        cfg.emberCount * ex.fireballScale * q * emberT,
        ex.embers,
      );
    }

    // Phase 1-2: Ballistic metal & timber fragments ejected from the hull breach.
    if (this.#layers.debris) {
      const debrisT = clamp(t / 0.18, 0, 1);
      ex.debrisDone = this.#queueUpTo(
        this.#debris,
        K_EXPLOSION,
        index,
        ex.debris * (ex.fragmentScale / Math.max(0.2, s)) * q * debrisT,
        ex.debrisDone,
      );
    }

    // Phase 1-3: Dense underwater detonation bubble cavity boiling to the surface.
    if (this.#layers.bubbles) {
      const bubbleT = clamp(t / 1.8, 0, 1);
      ex.bubbles = this.#queueUpTo(
        this.#bubbles,
        K_EXPLOSION,
        index,
        cfg.bubbleCount * ex.bubbleScale * this.#quality * (1 - (1 - bubbleT) ** 2.6),
        ex.bubbles,
      );
    }
  }

  #queue(system: ParticleSystem): SpawnQueue {
    return this.#queues.get(system) ?? IDLE_QUEUE;
  }

  /** Queues particles so the cumulative emitted count reaches `target`; returns the new count. */
  #queueUpTo(
    system: ParticleSystem,
    kind: number,
    index: number,
    target: number,
    done: number,
  ): number {
    const n = Math.floor(target - done);
    if (n <= 0) return done;
    this.#queue(system).push(kind, index, n);
    return done + n;
  }

  #emitSplashes(): void {
    const now = this.#clockS;
    const n = this.#cfg.splashSprayCount * this.#quality;
    for (let i = 0; i < this.#splashes.length; i++) {
      const sp = this.#splashes[i];
      if (!sp || sp.atS < 0 || sp.atS > now) continue;
      sp.atS = -2;
      const lod = navalLodScale(this.#distanceTo(sp.x, 0, sp.z), this.#lodDistanceScale);
      if (this.#layers.spray) {
        this.#queue(this.#spray).push(K_SPLASH, i, Math.max(1, n * sp.size * lod));
      }
      if (this.#layers.mist && sp.size > 0.6) this.#queue(this.#mist).push(K_SPLASH, i, 1);
      if (now - this.#lastSplashCueS > 0.12) {
        this.#lastSplashCueS = now;
        this.#cue('splash', sp.x, 0, sp.z, sp.size);
      }
    }
  }

  #emitBursts(): void {
    for (let i = 0; i < this.#bursts.length; i++) {
      const b = this.#bursts[i];
      if (!b?.active || b.intensity <= 0) continue;
      const intensity = b.intensity;
      // Mark fired-this-frame (keeps coordinates intact until scene.render drains queues).
      b.intensity = -intensity;
      const lod = navalLodScale(
        this.#distanceTo(b.x, b.y, b.z),
        this.#lodDistanceScale,
        this.#cfg,
        this.#opticMagnification,
      );
      const q = this.#quality * lod * intensity;
      if (b.kind === 'plumeMist') {
        // Queued directly via `emitMist` callback during `#impacts.update`; clear next frame.
        continue;
      }
      if (b.kind === 'engineSmoke') {
        if (this.#layers.smoke) this.#queue(this.#oilSmoke).push(K_BURST, i, Math.max(1, 4 * q));
        continue;
      }
      if (b.kind === 'kgunPuff') {
        if (this.#layers.smoke) this.#queue(this.#funnelSmoke).push(K_BURST, i, Math.max(3, 9 * q));
        if (this.#layers.mist) this.#queue(this.#mist).push(K_BURST, i, Math.max(2, 6 * q));
        continue;
      }
      if (b.kind === 'hullContact') {
        // Two hulls grinding under water: air and scale shaken loose, no smoke or fire.
        if (this.#layers.bubbles) this.#queue(this.#bubbles).push(K_BURST, i, Math.max(3, 26 * q));
        continue;
      }
      if (b.kind === 'boilerSteam') {
        if (this.#layers.mist) this.#queue(this.#mist).push(K_BURST, i, Math.max(4, 34 * q));
        if (this.#layers.bubbles) this.#queue(this.#bubbles).push(K_BURST, i, Math.max(6, 55 * q));
        this.#cue('steam', b.x, b.y, b.z, Math.min(1.4, intensity));
      } else if (b.kind === 'snap') {
        if (this.#layers.smoke) this.#queue(this.#smoke).push(K_BURST, i, Math.max(4, 28 * q));
        if (this.#layers.mist) this.#queue(this.#mist).push(K_BURST, i, Math.max(4, 24 * q));
        if (this.#layers.bubbles) {
          this.#queue(this.#bubbles).push(K_BURST, i, Math.max(10, 110 * q));
        }
        if (this.#layers.debris) this.#queue(this.#debris).push(K_BURST, i, Math.max(3, 24 * q));
        if (this.#layers.fire) this.#queue(this.#embers).push(K_BURST, i, Math.max(3, 22 * q));
        this.#impacts.spawnDetonationBurst(
          b.x,
          Math.max(0.4, b.y),
          b.z,
          0,
          1,
          0,
          0,
          this.#layers.fire ? Math.round(32 * intensity) : 0,
          this.#layers.debris ? Math.round(18 * intensity) : 0,
          Math.min(1.4, intensity),
          Math.round(Math.abs(b.x * 13 + b.z * 7) + 17),
        );
        this.#cue('hullBreak', b.x, b.y, b.z, Math.min(1.5, intensity));
        this.#cue('creak', b.x, b.y, b.z, Math.min(1.3, intensity));
        this.#cue('plunge', b.x, 0, b.z, Math.min(1.1, intensity * 0.85));
      } else {
        if (this.#layers.smoke) this.#queue(this.#smoke).push(K_BURST, i, Math.max(2, 12 * q));
        if (this.#layers.debris) this.#queue(this.#debris).push(K_BURST, i, Math.max(1, 10 * q));
        if (this.#layers.bubbles) this.#queue(this.#bubbles).push(K_BURST, i, Math.max(4, 34 * q));
        if (this.#layers.fire) this.#queue(this.#embers).push(K_BURST, i, Math.max(2, 10 * q));
        this.#cue('creak', b.x, b.y, b.z, Math.min(1.2, intensity));
      }
    }
  }

  #emitShips(dtS: number): void {
    const amb = this.ambience;
    const cfg = this.#cfg;
    amb.fire = 0;
    amb.bubbles = 0;
    for (let s = 0; s < this.#ships.length; s++) {
      const e = this.#ships[s];
      if (!e?.active) continue;
      const p = e.profile;
      const dist = this.#distanceTo(e.foamX, 0, e.foamZ);
      const lod = navalLodScale(dist, this.#lodDistanceScale, cfg, this.#opticMagnification);
      const frustumScale = this.#frustumEmissionScale(e.foamX, 0, e.foamZ, dist);
      const q = this.#quality * lod * frustumScale;

      // Damage points: smooth fire quenching as breaches approach wave level, boiling quench
      // steam during submersion, and full extinction once submerged.
      e.aboveCount = 0;
      let aboveSmokeLevel = 0;
      let aboveFireLevel = 0;
      let quenchSteamRate = 0;
      for (let k = 0; k < e.pointCount; k++) {
        Vector3.TransformCoordinatesFromFloatsToRef(
          e.points[k * 3] ?? 0,
          e.points[k * 3 + 1] ?? 0,
          e.points[k * 3 + 2] ?? 0,
          e.pointBody[k] === 1 ? e.worldB : e.world,
          this.#tmp,
        );
        e.worldPoints[k * 3] = this.#tmp.x;
        e.worldPoints[k * 3 + 1] = this.#tmp.y;
        e.worldPoints[k * 3 + 2] = this.#tmp.z;
        const surface = sampleWaveHeight(this.#tmp.x, this.#tmp.z, this.#timeS, this.#waves);
        const clearanceM = this.#tmp.y - surface;
        const above = clearanceM > 0.2 ? 1 : 0;
        const level = e.pointLevel[k] ?? 1;
        // Progressive quench factor in [0, 1] across `fireQuenchBandM` above the waves.
        const fireFactor = above
          ? Math.pow(clamp((clearanceM - 0.2) / cfg.fireQuenchBandM, 0, 1), 1.25)
          : 0;
        if (!above && e.burning[k] === 1) {
          e.steamPoint = k;
          if (this.#layers.mist) this.#queue(this.#mist).push(K_STEAM, s, 12 * this.#quality + 2);
          this.#cue('steam', this.#tmp.x, surface, this.#tmp.z, 0.85);
        } else if (
          clearanceM > -0.35 &&
          clearanceM < cfg.fireQuenchBandM * 0.85 &&
          e.fire * level > 0.16
        ) {
          // Waves washing into a burning breach throw up continuous white quench steam.
          e.steamPoint = k;
          quenchSteamRate += e.fire * level * (1 - fireFactor);
        }
        e.pointClearance[k] = fireFactor;
        e.above[k] = above && level > 0.04 ? 1 : 0;
        e.burning[k] = above && fireFactor > 0.08 && e.fire * level > 0.15 ? 1 : 0;
        if (e.above[k] === 1) {
          e.aboveCount++;
          aboveSmokeLevel += level * (0.45 + 0.55 * fireFactor);
          aboveFireLevel += level * fireFactor;
        }
      }
      if (quenchSteamRate > 0.02 && this.#layers.mist) {
        e.quenchSteamCarry += quenchSteamRate * 9 * q * dtS;
        const steamN = Math.floor(e.quenchSteamCarry);
        e.quenchSteamCarry -= steamN;
        if (steamN > 0) this.#queue(this.#mist).push(K_STEAM, s, steamN);
      } else {
        e.quenchSteamCarry = 0;
      }
      if (e.aboveCount > 0) {
        e.smokeCarry += p.smoke.rate * e.smoke * aboveSmokeLevel * q * dtS;
        e.fireCarry += p.smoke.fireRate * e.fire * aboveFireLevel * q * dtS;
        e.emberCarry += p.smoke.fireRate * 0.42 * e.fire * aboveFireLevel * q * dtS;
        const smokeN = Math.floor(e.smokeCarry);
        const fireN = Math.floor(e.fireCarry);
        const emberN = Math.floor(e.emberCarry);
        e.smokeCarry -= smokeN;
        e.fireCarry -= fireN;
        e.emberCarry -= emberN;
        if (this.#layers.smoke) {
          this.#queue(p.smoke.oily ? this.#oilSmoke : this.#smoke).push(K_SHIP, s, smokeN);
        }
        if (this.#layers.fire && fireN > 0) this.#queue(this.#fire).push(K_SHIP, s, fireN);
        if (this.#layers.fire && emberN > 0) this.#queue(this.#embers).push(K_SHIP, s, emberN);
      } else {
        e.smokeCarry = e.fireCarry = e.emberCarry = 0;
      }

      if (s < 64) this.#emitFunnels(e, s, q, dtS);

      if (e.aboveCount > 0 && aboveFireLevel > 0.05 && e.fire > amb.fire) {
        amb.fire = e.fire * clamp(aboveFireLevel, 0.25, 1);
        this.#pickAbovePoint(e, this.#tmp);
        amb.fireX = this.#tmp.x;
        amb.fireY = this.#tmp.y;
        amb.fireZ = this.#tmp.z;
      }
      if (e.bubbles > amb.bubbles) {
        amb.bubbles = e.bubbles;
        amb.bubblesX = e.foamX;
        amb.bubblesY = -4;
        amb.bubblesZ = e.foamZ;
      }

      e.bubbleCarry += p.bubbleRate * e.bubbles * this.#quality * frustumScale * dtS;
      const bubbleN = Math.floor(e.bubbleCarry);
      e.bubbleCarry -= bubbleN;
      if (this.#layers.bubbles) this.#queue(this.#bubbles).push(K_SHIP, s, bubbleN);

      if (e.plunges > e.seenPlunges) {
        e.seenPlunges = e.plunges;
        if (this.#layers.bubbles) this.#queue(this.#bubbles).push(K_PLUNGE, s, 260 * this.#quality);
        if (this.#layers.mist) this.#queue(this.#mist).push(K_PLUNGE, s, 14 * this.#quality);
        this.#cue('plunge', e.foamX, 0, e.foamZ, 1);
      }
      if (e.creaks > e.seenCreaks) {
        e.seenCreaks = e.creaks;
        this.#cue('creak', e.foamX, 0, e.foamZ, 0.7 + 0.3 * e.foam);
      }

      // Hull foam ellipse while the ship floods and over the wreck afterwards.
      const foam = e.foam * p.foam;
      if (foam > 0.02 && e.foamSlot < 0) e.foamSlot = this.#claimFoam('ship');
      const f = this.#foam[e.foamSlot];
      if (f) {
        f.x = e.foamX;
        f.z = e.foamZ;
        f.cosH = Math.cos(e.headingRad);
        f.sinH = Math.sin(e.headingRad);
        f.aspect = (0.8 * p.hull.lengthM) / p.hull.beamM;
        f.ring = 0;
        f.shape.radiusM = p.hull.beamM * (0.75 + 0.3 * foam);
        f.shape.intensity = foam;
        f.shape.ringM = 0;
        f.shape.rippleM = 0;
        f.shape.rippleAmp = 0;
        if (foam <= 0.01) {
          this.#releaseFoam(e.foamSlot);
          e.foamSlot = -1;
        }
      }
    }
    this.#updateShipFireLighting();
  }

  /**
   * Drives the single prewarmed persistent fire PointLight (strict 2-light cap with `#flash`)
   * and feeds up to 4 burning vessels into the ocean shader for flickering night/day water glow.
   */
  #updateShipFireLighting(): void {
    const fires = this.#oceanFires;
    fires.fill(0);
    if (!this.#layers.fire) {
      this.#fireLight.intensity = 0;
      return;
    }
    const maxOceanFires = this.#cfg.maxOceanFireLights;
    let bestScore = 0;
    let bestX = 0;
    let bestY = 0;
    let bestZ = 0;
    let bestPower = 0;
    let bestPhase = 0;
    let slotCount = 0;

    for (let s = 0; s < this.#ships.length; s++) {
      const e = this.#ships[s];
      if (!e?.active || e.aboveCount <= 0 || e.fire <= 0.05) continue;
      let sumX = 0;
      let sumY = 0;
      let sumZ = 0;
      let weightSum = 0;
      for (let k = 0; k < e.pointCount; k++) {
        if (e.above[k] !== 1) continue;
        const w = (e.pointLevel[k] ?? 1) * (e.pointClearance[k] ?? 0);
        if (w <= 0.04) continue;
        sumX += (e.worldPoints[k * 3] ?? 0) * w;
        sumY += (e.worldPoints[k * 3 + 1] ?? 0) * w;
        sumZ += (e.worldPoints[k * 3 + 2] ?? 0) * w;
        weightSum += w;
      }
      if (weightSum <= 0.05) continue;
      const fx = sumX / weightSum;
      const fy = sumY / weightSum;
      const fz = sumZ / weightSum;
      const phase = s * 2.13 + fx * 0.05;
      const flicker =
        0.84 +
        0.1 * Math.sin(this.#timeS * 8.3 + phase) +
        0.06 * Math.sin(this.#timeS * 19.7 + phase * 1.7);
      const power = clamp(e.fire * Math.min(1.6, 0.55 + weightSum * 0.35), 0, 1.5) * flicker;
      const dist = this.#distanceTo(fx, fy, fz);
      const score = power / (1 + dist * 0.008);
      if (score > bestScore) {
        bestScore = score;
        bestX = fx;
        bestY = fy;
        bestZ = fz;
        bestPower = power;
        bestPhase = phase;
      }
      if (slotCount < maxOceanFires) {
        const o = slotCount * 4;
        fires[o] = fx;
        fires[o + 1] = Math.max(0.5, fy);
        fires[o + 2] = fz;
        fires[o + 3] = power;
        slotCount++;
      } else {
        // Replace the weakest ocean fire reflection slot when more than 4 ships burn.
        let minIdx = -1;
        let minVal = power;
        for (let j = 0; j < maxOceanFires; j++) {
          const val = fires[j * 4 + 3] ?? 0;
          if (val < minVal) {
            minVal = val;
            minIdx = j;
          }
        }
        if (minIdx >= 0) {
          const o = minIdx * 4;
          fires[o] = fx;
          fires[o + 1] = Math.max(0.5, fy);
          fires[o + 2] = fz;
          fires[o + 3] = power;
        }
      }
    }

    if (bestPower <= 0.02) {
      this.#fireLight.intensity = 0;
      return;
    }
    const warmth = 0.42 + 0.08 * Math.sin(this.#timeS * 11.4 + bestPhase);
    this.#fireLight.position.set(bestX, Math.max(1.2, bestY + 1.8), bestZ);
    this.#fireLight.range = this.#cfg.fireLightRangeM * (0.85 + 0.35 * bestPower);
    this.#fireLight.diffuse.set(1, warmth, 0.11);
    this.#fireLight.specular.set(1, warmth + 0.14, 0.2);
    this.#fireLight.intensity = this.#cfg.fireLightIntensity * bestPower * this.#fireLightingBoost;
  }

  /** Reduces particle emission for ships far behind the active camera without stopping smoke trails. */
  #frustumEmissionScale(x: number, y: number, z: number, dist: number): number {
    if (!this.#hasCameraForward || dist < 65) return 1;
    const dx = (x - this.#cameraX) / dist;
    const dy = (y - this.#cameraY) / dist;
    const dz = (z - this.#cameraZ) / dist;
    const dot = dx * this.#camFwdX + dy * this.#camFwdY + dz * this.#camFwdZ;
    return dot < -0.18 ? this.#cfg.frustumBehindScale : 1;
  }

  /** Funnel exhaust: haze from every mouth above water; damaged funnels belch dark smoke. */
  #emitFunnels(e: ShipEffectsEmitter, s: number, q: number, dtS: number): void {
    const f = this.#cfg.funnel;
    for (let i = 0; i < e.funnelCount; i++) {
      Vector3.TransformCoordinatesFromFloatsToRef(
        e.funnels[i * 3] ?? 0,
        e.funnels[i * 3 + 1] ?? 0,
        e.funnels[i * 3 + 2] ?? 0,
        e.funnelBody[i] === 1 ? e.worldB : e.world,
        this.#tmp,
      );
      e.funnelWorld[i * 3] = this.#tmp.x;
      e.funnelWorld[i * 3 + 1] = this.#tmp.y;
      e.funnelWorld[i * 3 + 2] = this.#tmp.z;
      const surface = sampleWaveHeight(this.#tmp.x, this.#tmp.z, this.#timeS, this.#waves);
      const above = this.#tmp.y > surface + 0.3;
      e.funnelAbove[i] = above ? 1 : 0;
      const exhaust = e.funnelExhaust[i] ?? 0;
      if (!above || exhaust <= 0.01) {
        e.funnelCarry[i] = 0;
        continue;
      }
      const carry = (e.funnelCarry[i] ?? 0) + f.rate * exhaust * q * dtS;
      const n = Math.floor(carry);
      e.funnelCarry[i] = carry - n;
      if (n <= 0 || !this.#layers.smoke) continue;
      const soot = e.funnelSoot[i] ?? 0;
      const dark = Math.round(n * soot);
      const slot = s * MAX_FUNNELS + i;
      if (n - dark > 0) this.#queue(this.#funnelSmoke).push(K_FUNNEL, slot, n - dark);
      if (dark > 0) {
        this.#queue(e.profile.smoke.oily ? this.#oilSmoke : this.#smoke).push(K_FUNNEL, slot, dark);
      }
    }
  }

  #pushPlume(ex: Explosion, glow: number): void {
    if (!this.#layers.plume) return;
    const cfg = this.#cfg;
    const apex = cfg.plumeHeightM * ex.plumeHeightScale;
    const radius = cfg.plumeRadiusM * ex.plumeRadiusScale;
    if (ex.ageS > plumeFallS(Math.max(0.25, ex.plumeHeightScale)) * 2.2 + 2.2) return;
    const lean = ex.deep ? 0 : 0.045;

    // 1. Dense opaque main water column core.
    this.#plumes.push(
      ex.x,
      ex.y,
      ex.z,
      ex.ageS,
      apex,
      radius,
      ex.seed,
      PLUME_SHELL_CORE,
      glow,
      ex.outX * lean,
      ex.outZ * lean,
    );

    // 2. Wide churning sea-surface base boil dome rooting the column solidly into the waves.
    this.#plumes.push(
      ex.x + ex.outX * radius * 0.3,
      ex.y,
      ex.z + ex.outZ * radius * 0.3,
      ex.ageS * 1.1,
      apex * 0.26,
      radius * 1.5,
      ex.seed + 1.9,
      PLUME_SHELL_DOME,
      glow * 1.15,
      ex.outX * lean * 0.55,
      ex.outZ * lean * 0.55,
    );

    // 3. Expanding radial shock-vapor & pulverized spray skirt racing outward across the water.
    if (ex.vaporRingScale > 0.1 && ex.ageS < 2.2 * Math.sqrt(Math.max(0.4, ex.vaporRingScale))) {
      this.#plumes.push(
        ex.x + ex.outX * radius * 0.22,
        ex.y,
        ex.z + ex.outZ * radius * 0.22,
        ex.ageS,
        Math.max(6, apex * 0.22),
        cfg.plumeRadiusM * ex.vaporRingScale * 1.45,
        ex.seed + 3.7,
        PLUME_SHELL_VAPOR,
        glow * 0.9,
        ex.outX * 0.06,
        ex.outZ * 0.06,
      );
    }

    // 4. Asymmetric angled branching water jets (scaled cleanly by graphics quality).
    if (!ex.deep) {
      const jetCount = this.#quality >= 0.9 ? 4 : 2;
      for (let j = 0; j < jetCount; j++) {
        const h1 = fractSin(ex.seed * 13.7 + j * 4.31);
        const h2 = fractSin(ex.seed * 29.3 + j * 7.17);
        const angle = (j / jetCount) * Math.PI * 2 + h1 * 1.35;
        // Bias jets predominantly outward from the struck hull while keeping a 360 deg organic silhouette.
        const jDirX = Math.cos(angle) * 0.72 + ex.outX * 0.64;
        const jDirZ = Math.sin(angle) * 0.72 + ex.outZ * 0.64;
        const jLen = Math.hypot(jDirX, jDirZ) || 1;
        const jetLean = 0.055 + h2 * 0.075;
        const jetApex = apex * (0.7 + h1 * 0.38);
        const jetRadius = radius * (0.52 + h2 * 0.24);
        const jetDelay = j * 0.025;
        const jetAge = Math.max(0, ex.ageS - jetDelay);
        if (jetAge > 0.001) {
          this.#plumes.push(
            ex.x + (jDirX / jLen) * radius * 0.35,
            ex.y,
            ex.z + (jDirZ / jLen) * radius * 0.35,
            jetAge,
            jetApex,
            jetRadius,
            ex.seed + 5.1 + j * 2.9,
            PLUME_SHELL_JET,
            glow * 0.75,
            (jDirX / jLen) * jetLean,
            (jDirZ / jLen) * jetLean,
          );
        }
      }
    }

    // 5. Outer collapsing water curtain & mist veil shedding off the main trunk.
    this.#plumes.push(
      ex.x,
      ex.y,
      ex.z,
      Math.max(0, ex.ageS * 0.9 - 0.04),
      apex * 1.0,
      radius * 1.08,
      ex.seed + 11.7,
      PLUME_SHELL_CURTAIN,
      glow * 0.55,
      ex.outX * lean,
      ex.outZ * lean,
    );
  }

  #updateFlash(envelope: number): void {
    const ex = this.#explosions[this.#flashExplosion];
    if (!ex?.active || envelope <= 0.001 || !this.#layers.fire) {
      if (!this.#impactLightActive) {
        this.#flash.intensity = 0;
        this.#ocean.setNavalFlash(0, 0, 0, 0);
      }
      return;
    }
    const s = Math.sqrt(Math.max(0.3, ex.flashScale));
    // Hot white-yellow detonation flash shifting to deep orange breach glow as it decays.
    const hot = clamp((envelope - 0.25) / 0.75, 0, 1);
    this.#flash.diffuse.set(1, 0.48 + 0.46 * hot, 0.14 + 0.64 * hot);
    this.#flash.specular.set(1, 0.62 + 0.34 * hot, 0.24 + 0.62 * hot);
    this.#flash.position.set(
      ex.x + ex.outX * 3.5,
      Math.max(ex.y + 1.5, ex.impactY + 2.5),
      ex.z + ex.outZ * 3.5,
    );
    this.#flash.range = this.#cfg.flashRangeM * s;
    this.#flash.intensity = this.#cfg.flashIntensity * envelope * s;
    this.#ocean.setNavalFlash(ex.x, ex.y, ex.z, envelope * s * 1.25);
  }

  #updateFoam(dtS: number): void {
    const oceanEnabled = this.#layers.ocean ? 1 : 0;
    for (let i = 0; i < this.#foam.length; i++) {
      const f = this.#foam[i];
      if (!f) continue;
      const o = i * 4;
      if (f.owner === 'explosion') {
        // Explosion foam ages on its own and lingers long after the blast.
        f.ageS += dtS;
        explosionFoamAt(f.ageS, f.scale, f.shape);
        f.ring = shockRingStrength(f.ageS);
        // Surface turbulence peaks through the initial dome and falling-water curtain deluge.
        const fall = plumeFallS(f.scale);
        const earlyChurn = Math.exp(-f.ageS / (2.4 * Math.sqrt(f.scale)));
        const rainChurn = Math.exp(-(((f.ageS - fall * 0.85) / (fall * 0.45)) ** 2)) * 0.85;
        f.turbulence = clamp(earlyChurn + rainChurn, 0, 1);
        if (f.shape.intensity <= 0 && f.ageS > 1) this.#releaseFoam(i);
      }
      if (f.owner === 'free') {
        this.#foamA[o + 3] = 0;
        this.#foamB[o + 3] = 0;
        this.#foamC[o + 3] = 0;
        this.#foamD[o] = 0;
        this.#foamD[o + 1] = 0;
        this.#foamD[o + 3] = 0;
        continue;
      }
      const shape = f.shape;
      this.#foamA[o] = f.x;
      this.#foamA[o + 1] = f.z;
      this.#foamA[o + 2] = shape.radiusM;
      this.#foamA[o + 3] = shape.intensity * oceanEnabled;
      this.#foamB[o] = shape.ringM;
      this.#foamB[o + 1] = shape.ringWidthM;
      this.#foamB[o + 2] = shape.rippleM;
      this.#foamB[o + 3] = shape.rippleAmp * oceanEnabled;
      this.#foamC[o] = f.cosH;
      this.#foamC[o + 1] = f.sinH;
      this.#foamC[o + 2] = f.aspect;
      this.#foamC[o + 3] = f.ring * oceanEnabled;
      this.#foamD[o] = shape.displaceM * oceanEnabled;
      this.#foamD[o + 1] = f.turbulence * oceanEnabled;
      this.#foamD[o + 2] = f.seed;
      this.#foamD[o + 3] = oceanEnabled;
    }
  }

  #claimFoam(owner: 'explosion' | 'ship'): number {
    let free = this.#foam.findIndex((f) => f.owner === 'free');
    if (free < 0) {
      // Recycle the faintest explosion patch.
      let best = Infinity;
      for (let i = 0; i < this.#foam.length; i++) {
        const f = this.#foam[i];
        if (!f) continue;
        if (f.owner === 'explosion' && f.shape.intensity < best) {
          best = f.shape.intensity;
          free = i;
        }
      }
      if (free < 0) return -1;
    }
    const f = this.#foam[free];
    if (!f) return -1;
    f.owner = owner;
    f.shape.intensity = 0;
    f.shape.rippleAmp = 0;
    f.ring = 0;
    return free;
  }

  #releaseFoam(index: number): void {
    const f = this.#foam[index];
    if (f) {
      f.owner = 'free';
      f.shape.intensity = 0;
    }
  }

  #endExplosion(ex: Explosion): void {
    ex.active = false;
    if (this.#explosions[this.#flashExplosion] === ex) this.#flashExplosion = -1;
  }

  #cue(kind: NavalSoundKind, x: number, y: number, z: number, intensity: number): void {
    if (this.#soundCount >= SOUND_QUEUE) return;
    const i = this.#soundCount++;
    this.#soundKinds[i] = kind;
    this.#soundData[i * 4] = x;
    this.#soundData[i * 4 + 1] = y;
    this.#soundData[i * 4 + 2] = z;
    this.#soundData[i * 4 + 3] = intensity;
  }

  #distanceTo(x: number, y: number, z: number): number {
    return Math.hypot(x - this.#cameraX, y - this.#cameraY, z - this.#cameraZ);
  }

  #scheduleSplash(x: number, z: number, inS: number, size: number): void {
    const sp = this.#splashes[this.#splashCursor];
    this.#splashCursor = (this.#splashCursor + 1) % this.#splashes.length;
    // A splash firing this frame keeps its slot until its particles have spawned.
    if (!sp || sp.atS === -2) return;
    sp.atS = this.#clockS + inS;
    sp.x = x;
    sp.z = z;
    sp.size = size;
  }

  // --- spawn functions (called by Babylon per new particle; allocation-free) ---------------

  readonly #spawnSpray = (_world: Matrix, out: Vector3, p: Particle): void => {
    const queue = this.#queue(this.#spray);
    const kind = queue.next();
    const g = GRAVITY * this.#cfg.waterGravityScale;
    if (kind === K_SPLASH) {
      const sp = this.#splashes[queue.index];
      if (!sp) {
        kill(p, out);
        return;
      }
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 1.6 * sp.size;
      out.set(sp.x + Math.cos(a) * r, 0, sp.z + Math.sin(a) * r);
      out.y = sampleWaveHeight(out.x, out.z, this.#timeS, this.#waves) + 0.1;
      const up = (2.5 + Math.random() * 5.5) * Math.sqrt(sp.size);
      const side = 0.5 + Math.random() * 2;
      p.direction.set(Math.cos(a) * side, up, Math.sin(a) * side);
      p.lifeTime = ballisticLandingS(up, 0.1, g);
      this.#scaleParticle(this.#spray, 0.45 + 0.35 * sp.size);
      return;
    }
    const ex =
      kind === K_EXPLOSION || kind === K_EXPLOSION + 8 ? this.#explosions[queue.index] : undefined;
    if (!ex) {
      kill(p, out);
      return;
    }
    const s = ex.plumeRadiusScale;
    const hs = ex.plumeHeightScale;
    const a = Math.random() * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    let up: number;
    let side: number;
    if (kind === K_EXPLOSION) {
      // Massive burst of water clumps & jets erupting around the column base.
      const r = this.#cfg.plumeRadiusM * s * Math.sqrt(Math.random()) * 0.8;
      out.set(ex.x + ca * r, ex.y + Math.random() * 2.2, ex.z + sa * r);
      const apex = this.#cfg.plumeHeightM * hs;
      up = Math.sqrt(2 * g * apex) * (0.22 + 0.72 * Math.random() ** 0.75);
      side = (0.8 + Math.random() * 2.8) * Math.sqrt(s);
    } else {
      // Heavy falling water curtains peeling outward as the massive crown collapses.
      const apex = this.#cfg.plumeHeightM * hs;
      const h = apex * (0.22 + 0.68 * Math.random());
      const r = this.#cfg.plumeRadiusM * s * (0.85 + Math.random() * 0.6);
      out.set(ex.x + ca * r, ex.y + h, ex.z + sa * r);
      up = -1.5 + Math.random() * 4.5;
      side = (0.6 + Math.random() * 2.0) * Math.sqrt(s);
    }
    const lean = up * 0.04;
    p.direction.set(ca * side + ex.outX * lean, up, sa * side + ex.outZ * lean);
    const height = out.y - ex.y;
    p.lifeTime = ballisticLandingS(up, height, g);
    const lodBoost = 1 / Math.sqrt(Math.max(0.25, ex.lod));
    this.#scaleParticle(this.#spray, (1.25 + Math.random() * 1.45) * Math.sqrt(s) * lodBoost);
    // Falling water jets & clumps trigger dense secondary ocean splashes where they land.
    if (++this.#sprayCounter % 6 === 0) {
      this.#scheduleSplash(
        out.x + p.direction.x * p.lifeTime,
        out.z + p.direction.z * p.lifeTime,
        p.lifeTime,
        clamp(0.55 + up / 24, 0.45, 1.8),
      );
    }
  };

  readonly #spawnMist = (_world: Matrix, out: Vector3, p: Particle): void => {
    const queue = this.#queue(this.#mist);
    const kind = queue.next();
    const cfg = this.#cfg;
    const wind = Math.random() * 0.6 + 0.4;
    p.lifeTime = 3.5 + Math.random() * 4;
    if (kind === K_EXPLOSION) {
      const ex = this.#explosions[queue.index];
      if (!ex) {
        kill(p, out);
        return;
      }
      const s = ex.vaporRingScale;
      const apex = cfg.plumeHeightM * ex.plumeHeightScale;
      const g = GRAVITY * cfg.waterGravityScale;
      const v0 = Math.sqrt(2 * g * apex);
      const top = Math.max(2, Math.min(apex, v0 * ex.ageS - 0.5 * g * ex.ageS * ex.ageS));
      const a = Math.random() * Math.PI * 2;
      const r =
        cfg.plumeRadiusM *
        ex.plumeRadiusScale *
        (0.6 + Math.random() * 0.85) *
        (1 + ex.ageS * 0.25);
      out.set(ex.x + Math.cos(a) * r, ex.y + top * Math.random() ** 0.8, ex.z + Math.sin(a) * r);
      const outward = 1.4 + Math.random() * 3.8;
      p.direction.set(
        Math.cos(a) * outward + cfg.windXMps * wind,
        Math.random() * 1.8,
        Math.sin(a) * outward + cfg.windZMps * wind,
      );
      this.#scaleParticle(this.#mist, Math.sqrt(Math.max(0.3, s)) * (0.7 + Math.random() * 0.6));
      return;
    }
    if (kind === K_SPLASH) {
      const sp = this.#splashes[queue.index];
      if (!sp) {
        kill(p, out);
        return;
      }
      out.set(sp.x, sampleWaveHeight(sp.x, sp.z, this.#timeS, this.#waves) + 1, sp.z);
      p.direction.set(cfg.windXMps * wind, 0.6, cfg.windZMps * wind);
      p.lifeTime = 2 + Math.random() * 2;
      this.#scaleParticle(this.#mist, 0.3 * sp.size);
      return;
    }
    if (kind === K_BURST) {
      const b = this.#bursts[queue.index];
      if (!b) {
        kill(p, out);
        return;
      }
      const isSteam = b.kind === 'boilerSteam';
      const isKgun = b.kind === 'kgunPuff';
      const isPlumeMist = b.kind === 'plumeMist';
      const mag = Math.abs(b.intensity || 1);
      const spread = isKgun ? 1.4 : isPlumeMist ? 6.5 * mag : isSteam ? 4.5 : 6.0;
      out.set(
        b.x + (Math.random() - 0.5) * spread,
        Math.max(
          sampleWaveHeight(b.x, b.z, this.#timeS, this.#waves) + 0.6,
          b.y + (Math.random() - 0.35) * (isPlumeMist ? 5.5 * mag : 2.0),
        ),
        b.z + (Math.random() - 0.5) * spread,
      );
      p.direction.set(
        cfg.windXMps * (isPlumeMist ? 0.72 : 0.5) + (Math.random() - 0.5) * (isKgun ? 2.6 : 3.8),
        isKgun
          ? 2.2 + Math.random() * 2.4
          : isPlumeMist
            ? 0.4 + Math.random() * 2.4
            : isSteam
              ? 5.5 + Math.random() * 6.5
              : 2.2 + Math.random() * 4.0,
        cfg.windZMps * (isPlumeMist ? 0.72 : 0.5) + (Math.random() - 0.5) * (isKgun ? 2.6 : 3.8),
      );
      if (isKgun) {
        p.lifeTime = 1.6 + Math.random() * 1.4;
        this.#scaleParticle(this.#mist, 0.24 + Math.random() * 0.18);
        return;
      }
      if (isPlumeMist) {
        p.lifeTime = 3.2 + Math.random() * 3.4;
        this.#scaleParticle(this.#mist, (0.45 + Math.random() * 0.42) * Math.sqrt(mag));
        return;
      }
      p.lifeTime = isSteam ? 4.5 + Math.random() * 4.5 : 3 + Math.random() * 3;
      this.#scaleParticle(
        this.#mist,
        isSteam ? 0.9 + Math.random() * 0.7 : 0.65 + Math.random() * 0.45,
      );
      return;
    }
    const e = this.#ships[queue.index];
    if (!e || (kind !== K_STEAM && kind !== K_PLUNGE)) {
      kill(p, out);
      return;
    }
    if (kind === K_STEAM) {
      const k = e.steamPoint * 3;
      out.set(e.worldPoints[k] ?? 0, 0, e.worldPoints[k + 2] ?? 0);
      out.y = sampleWaveHeight(out.x, out.z, this.#timeS, this.#waves) + 0.5;
      p.direction.set(
        cfg.windXMps * 0.4 + (Math.random() - 0.5),
        2.5 + Math.random() * 3,
        cfg.windZMps * 0.4,
      );
      this.#scaleParticle(this.#mist, 0.45 + Math.random() * 0.3);
    } else {
      const half = e.profile.hull.lengthM * 0.3;
      const along = (Math.random() * 2 - 1) * half;
      out.set(
        e.foamX + Math.sin(e.headingRad) * along,
        0.5,
        e.foamZ + Math.cos(e.headingRad) * along,
      );
      p.direction.set(cfg.windXMps * 0.5, 3 + Math.random() * 4, cfg.windZMps * 0.5);
      this.#scaleParticle(this.#mist, 0.6 + Math.random() * 0.5);
    }
  };

  readonly #spawnSmoke = (_world: Matrix, out: Vector3, p: Particle): void => {
    // All smoke systems share this function; the particle knows which one emitted it.
    const system =
      p.particleSystem === this.#oilSmoke
        ? this.#oilSmoke
        : p.particleSystem === this.#funnelSmoke
          ? this.#funnelSmoke
          : this.#smoke;
    const queue = this.#queue(system);
    const kind = queue.next();
    const cfg = this.#cfg;
    const wind = 0.5 + Math.random() * 0.5;
    if (kind === K_FUNNEL) {
      const e = this.#ships[Math.floor(queue.index / MAX_FUNNELS)];
      const i = queue.index % MAX_FUNNELS;
      if (!e?.active || i >= e.funnelCount || e.funnelAbove[i] !== 1) {
        kill(p, out);
        return;
      }
      const f = cfg.funnel;
      const exhaust = e.funnelExhaust[i] ?? 0;
      const soot = e.funnelSoot[i] ?? 0;
      // Scatter over the open mouth, slightly above the rim so puffs never start inside the cowl.
      const r = e.funnelRadiusM * f.mouthSpread * Math.sqrt(Math.random());
      const a = Math.random() * Math.PI * 2;
      out.set(
        (e.funnelWorld[i * 3] ?? 0) + Math.cos(a) * r,
        (e.funnelWorld[i * 3 + 1] ?? 0) + 0.15 + Math.random() * 0.25,
        (e.funnelWorld[i * 3 + 2] ?? 0) + Math.sin(a) * r,
      );
      const rise = f.idleRiseMps + (f.riseMps - f.idleRiseMps) * exhaust;
      const jitter = 0.35 + 0.4 * soot;
      p.direction.set(
        cfg.windXMps * wind + e.velX * f.inheritVelocity + (Math.random() - 0.5) * jitter * 2,
        rise * (0.8 + Math.random() * 0.4),
        cfg.windZMps * wind + e.velZ * f.inheritVelocity + (Math.random() - 0.5) * jitter * 2,
      );
      p.lifeTime = f.lifeS[0] + (f.lifeS[1] - f.lifeS[0]) * Math.random();
      const size = f.sizeM * (0.8 + Math.random() * 0.4) * (0.75 + 0.25 * exhaust) * (1 + soot);
      this.#scaleParticle(system, system === this.#funnelSmoke ? size : size * 0.55);
      return;
    }
    if (kind === K_EXPLOSION) {
      const ex = this.#explosions[queue.index];
      if (!ex) {
        kill(p, out);
        return;
      }
      const s = Math.max(0.35, ex.smokeScale);
      const r = 2.6 * Math.sqrt(s) * Math.sqrt(Math.random());
      const a = Math.random() * Math.PI * 2;
      out.set(
        ex.x - ex.outX * 1.4 + Math.cos(a) * r,
        ex.hullY + Math.random() * 3.2,
        ex.z - ex.outZ * 1.4 + Math.sin(a) * r,
      );
      const burst = 2.2 + Math.random() * 4.5;
      p.direction.set(
        cfg.windXMps * wind + ex.outX * 3.4 + Math.cos(a) * burst,
        4.6 + Math.random() * 8.4,
        cfg.windZMps * wind + ex.outZ * 3.4 + Math.sin(a) * burst,
      );
      p.lifeTime = 9.5 + Math.random() * 9.5;
      this.#scaleParticle(system, 7.6 * Math.sqrt(s) * (0.7 + Math.random() * 0.72));
      return;
    }
    if (kind === K_BURST) {
      const b = this.#bursts[queue.index];
      if (!b) {
        kill(p, out);
        return;
      }
      if (b.kind === 'engineSmoke') {
        out.set(b.x, b.y, b.z);
        p.direction.set(cfg.windXMps * wind, 1.3, cfg.windZMps * wind);
        p.lifeTime = 2.2 + Math.random();
        this.#scaleParticle(system, 2 + Math.random() * 1.8);
        return;
      }
      out.set(
        b.x + (Math.random() - 0.5) * 7,
        b.y + Math.random() * 2.5,
        b.z + (Math.random() - 0.5) * 7,
      );
      p.direction.set(
        cfg.windXMps * wind + (Math.random() - 0.5) * 2.5,
        2.8 + Math.random() * 4.5,
        cfg.windZMps * wind + (Math.random() - 0.5) * 2.5,
      );
      p.lifeTime = 7 + Math.random() * 7;
      this.#scaleParticle(system, 5.2 + Math.random() * 3.5);
      return;
    }
    const e = kind === K_SHIP ? this.#ships[queue.index] : undefined;
    if (!e || !this.#pickAbovePoint(e, out)) {
      kill(p, out);
      return;
    }
    const jitter = 1.9;
    out.x += (Math.random() - 0.5) * jitter;
    out.y += 0.35 + Math.random() * 1.4;
    out.z += (Math.random() - 0.5) * jitter;
    p.direction.set(
      cfg.windXMps * wind + e.velX * 0.2 + (Math.random() - 0.5) * 1.6,
      2.8 + Math.random() * 3.4,
      cfg.windZMps * wind + e.velZ * 0.2 + (Math.random() - 0.5) * 1.6,
    );
    p.lifeTime = 10 + Math.random() * 10;
    this.#scaleParticle(system, e.profile.smoke.sizeM * (0.72 + Math.random() * 0.68));
  };

  readonly #spawnFire = (_world: Matrix, out: Vector3, p: Particle): void => {
    const queue = this.#queue(this.#fire);
    const kind = queue.next();
    const cfg = this.#cfg;
    if (kind === K_EXPLOSION) {
      const ex = this.#explosions[queue.index];
      if (!ex) {
        kill(p, out);
        return;
      }
      const fs = Math.max(0.2, ex.fireballScale);
      const a = Math.random() * Math.PI * 2;
      const fastTongue = Math.random() < 0.45;
      const r = (fastTongue ? 1.8 : 3.4) * Math.sqrt(fs) * Math.sqrt(Math.random());
      const originY = Math.max(ex.y + 0.35, ex.impactY);
      out.set(
        ex.x + ex.outX * 1.2 + Math.cos(a) * r,
        originY + Math.random() * (fastTongue ? 4.8 : 3.4) * Math.sqrt(fs),
        ex.z + ex.outZ * 1.2 + Math.sin(a) * r,
      );
      if (fastTongue) {
        // High-velocity fiery jets & incandescent tongues blasting out through the breach.
        const burst = 6.5 + Math.random() * 13;
        p.direction.set(
          Math.cos(a) * burst + ex.outX * 15,
          10.5 + Math.random() * 17,
          Math.sin(a) * burst + ex.outZ * 15,
        );
        p.lifeTime = 0.34 + Math.random() * 0.48;
        this.#scaleParticle(this.#fire, (2.2 + Math.random() * 2.1) * Math.sqrt(fs));
      } else {
        // Tight turbulent incandescent breach core (paired with dark smoke & 3D flash core).
        const burst = 3.2 + Math.random() * 7.5;
        p.direction.set(
          Math.cos(a) * burst + ex.outX * 7.2,
          5.8 + Math.random() * 12.5,
          Math.sin(a) * burst + ex.outZ * 7.2,
        );
        p.lifeTime = 0.58 + Math.random() * 0.82;
        this.#scaleParticle(this.#fire, (4.4 + Math.random() * 3.1) * Math.sqrt(fs));
      }
      return;
    }
    const e = kind === K_SHIP ? this.#ships[queue.index] : undefined;
    if (!e) {
      kill(p, out);
      return;
    }
    const clearance = this.#pickBurningPoint(e, out);
    if (clearance <= 0.02) {
      kill(p, out);
      return;
    }
    // Multi-focus organic flames: compact licking cores + taller irregular outer tongues.
    const isCore = Math.random() < 0.42;
    const spread = isCore ? 1.15 : 2.65;
    out.x += (Math.random() - 0.5) * spread;
    out.y += isCore ? Math.random() * 0.35 : 0.25 + Math.random() * 0.9;
    out.z += (Math.random() - 0.5) * spread;
    const rise =
      (isCore ? 1.6 + Math.random() * 2.2 : 2.6 + Math.random() * 4.2) * (0.55 + 0.45 * clearance);
    p.direction.set(
      cfg.windXMps * 0.32 + e.velX * 0.25 + (Math.random() - 0.5) * 1.4,
      rise,
      cfg.windZMps * 0.32 + e.velZ * 0.25 + (Math.random() - 0.5) * 1.4,
    );
    p.lifeTime = isCore ? 0.38 + Math.random() * 0.42 : 0.55 + Math.random() * 0.72;
    const scale =
      e.profile.smoke.fireSizeM *
      (isCore ? 0.52 + Math.random() * 0.38 : 0.75 + Math.random() * 0.65) *
      (0.45 + 0.55 * clearance);
    this.#fire.minScaleX = this.#fire.maxScaleX = scale * (isCore ? 0.85 : 0.78);
    this.#fire.minScaleY = this.#fire.maxScaleY = scale * (isCore ? 1.05 : 1.35);
  };

  readonly #spawnEmber = (_world: Matrix, out: Vector3, p: Particle): void => {
    const queue = this.#queue(this.#embers);
    const kind = queue.next();
    const cfg = this.#cfg;
    if (kind === K_EXPLOSION) {
      const ex = this.#explosions[queue.index];
      if (!ex) {
        kill(p, out);
        return;
      }
      const a = Math.random() * Math.PI * 2;
      const r = (1.5 + Math.random() * 3.5) * Math.sqrt(Math.max(0.3, ex.fireballScale));
      out.set(
        ex.x + ex.outX * 0.8 + Math.cos(a) * r,
        Math.max(ex.y + 0.5, ex.impactY) + Math.random() * 3.2,
        ex.z + ex.outZ * 0.8 + Math.sin(a) * r,
      );
      const side = 5 + Math.random() * 14;
      p.direction.set(
        Math.cos(a) * side + ex.outX * 11 + cfg.windXMps * 0.45,
        9 + Math.random() * 18,
        Math.sin(a) * side + ex.outZ * 11 + cfg.windZMps * 0.45,
      );
      p.lifeTime = 1.4 + Math.random() * 2.4;
      this.#scaleParticle(this.#embers, 0.9 + Math.random() * 1.1);
      return;
    }
    if (kind === K_BURST) {
      const b = this.#bursts[queue.index];
      if (!b) {
        kill(p, out);
        return;
      }
      const a = Math.random() * Math.PI * 2;
      out.set(
        b.x + (Math.random() - 0.5) * 4,
        Math.max(0.5, b.y) + Math.random() * 1.6,
        b.z + (Math.random() - 0.5) * 4,
      );
      const side = 3 + Math.random() * 9;
      p.direction.set(Math.cos(a) * side, 5 + Math.random() * 11, Math.sin(a) * side);
      p.lifeTime = 1.0 + Math.random() * 1.8;
      this.#scaleParticle(this.#embers, 0.85 + Math.random() * 0.9);
      return;
    }
    const e = kind === K_SHIP ? this.#ships[queue.index] : undefined;
    if (!e || this.#pickBurningPoint(e, out) <= 0.05) {
      kill(p, out);
      return;
    }
    out.x += (Math.random() - 0.5) * 2.6;
    out.y += 0.5 + Math.random() * 1.4;
    out.z += (Math.random() - 0.5) * 2.6;
    p.direction.set(
      cfg.windXMps * (0.45 + Math.random() * 0.5) + (Math.random() - 0.5) * 2.6,
      3.2 + Math.random() * 5.8,
      cfg.windZMps * (0.45 + Math.random() * 0.5) + (Math.random() - 0.5) * 2.6,
    );
    p.lifeTime = 1.6 + Math.random() * 2.6;
    this.#scaleParticle(this.#embers, 0.75 + Math.random() * 0.95);
  };

  readonly #spawnBubble = (_world: Matrix, out: Vector3, p: Particle): void => {
    const queue = this.#queue(this.#bubbles);
    const kind = queue.next();
    const rise = 0.8 + Math.random() * 1.6;
    let size = 0.25 + Math.random() * 0.6;
    if (kind === K_EXPLOSION) {
      const ex = this.#explosions[queue.index];
      if (!ex) {
        kill(p, out);
        return;
      }
      const s = ex.scale * (ex.deep ? 1.6 : 1);
      const a = Math.random() * Math.PI * 2;
      const r = 4 * s * Math.sqrt(Math.random());
      out.set(
        ex.x + Math.cos(a) * r,
        -ex.depthM + (Math.random() - 0.5) * 3 * s,
        ex.z + Math.sin(a) * r,
      );
      size *= 1 + Math.random() * 1.8 * s;
    } else if (kind === K_BURST) {
      const b = this.#bursts[queue.index];
      if (!b) {
        kill(p, out);
        return;
      }
      out.set(
        b.x + (Math.random() - 0.5) * 10,
        Math.min(-1.2, b.y - 2 - Math.random() * 6),
        b.z + (Math.random() - 0.5) * 10,
      );
      size *= 1.3 + Math.random() * 1.6;
    } else {
      const e = this.#ships[queue.index];
      if (!e) {
        kill(p, out);
        return;
      }
      const hull = e.profile.hull;
      if (kind === K_PLUNGE) {
        const along = (Math.random() * 2 - 1) * hull.lengthM * 0.4;
        out.set(
          e.foamX + Math.sin(e.headingRad) * along + (Math.random() - 0.5) * hull.beamM,
          -2 - Math.random() * 10,
          e.foamZ + Math.cos(e.headingRad) * along + (Math.random() - 0.5) * hull.beamM,
        );
        size *= 1.5 + Math.random() * 2;
      } else if (this.#pickSubmergedPoint(e, out)) {
        // Air venting from a flooded breach.
        out.x += (Math.random() - 0.5) * 1.6;
        out.y += (Math.random() - 0.5) * 1.2;
        out.z += (Math.random() - 0.5) * 1.6;
      } else {
        // Air escaping through hull openings below the waterline.
        Vector3.TransformCoordinatesFromFloatsToRef(
          (Math.random() * 2 - 1) * hull.beamM * 0.5,
          -Math.random() * hull.draughtM + hull.deckM * Math.random() * 0.6,
          (Math.random() * 2 - 1) * hull.lengthM * 0.45,
          e.world,
          out,
        );
      }
    }
    const surface = sampleWaveHeight(out.x, out.z, this.#timeS, this.#waves);
    const depth = surface - out.y;
    p.lifeTime = depth > 0.3 ? Math.min(14, depth / rise) : 0;
    p.direction.set((Math.random() - 0.5) * 0.4, rise, (Math.random() - 0.5) * 0.4);
    this.#scaleParticle(this.#bubbles, size);
  };

  readonly #spawnDebris = (_world: Matrix, out: Vector3, p: Particle): void => {
    const queue = this.#queue(this.#debris);
    const kind = queue.next();
    if (kind === K_BURST) {
      const b = this.#bursts[queue.index];
      if (!b) {
        kill(p, out);
        return;
      }
      const a = Math.random() * Math.PI * 2;
      out.set(
        b.x + (Math.random() - 0.5) * 5,
        b.y + Math.random() * 2,
        b.z + (Math.random() - 0.5) * 5,
      );
      const up = 3 + Math.random() * 9;
      const side = 2 + Math.random() * 6;
      p.direction.set(Math.cos(a) * side, up, Math.sin(a) * side);
      const seaY = sampleWaveHeight(out.x, out.z, this.#timeS, this.#waves);
      p.lifeTime = ballisticLandingS(up, Math.max(0.2, out.y - seaY), GRAVITY);
      this.#scaleParticle(this.#debris, 0.55 + Math.random() * 0.65);
      return;
    }
    const ex = kind === K_EXPLOSION ? this.#explosions[queue.index] : undefined;
    if (!ex) {
      kill(p, out);
      return;
    }
    const a = Math.random() * Math.PI * 2;
    out.set(ex.x - ex.outX * 1.5, ex.hullY + Math.random() * 2.5, ex.z - ex.outZ * 1.5);
    const up = (10 + Math.random() * 24) * Math.sqrt(ex.scale);
    const side = (4 + Math.random() * 12) * Math.sqrt(ex.scale);
    p.direction.set(
      Math.cos(a) * side + ex.outX * side * 0.75,
      up,
      Math.sin(a) * side + ex.outZ * side * 0.75,
    );
    p.lifeTime = ballisticLandingS(up, out.y - ex.y, GRAVITY);
    this.#scaleParticle(this.#debris, (0.85 + Math.random() * 0.9) * Math.sqrt(ex.scale));
    if (Math.random() < 0.48) {
      this.#scheduleSplash(
        out.x + p.direction.x * p.lifeTime,
        out.z + p.direction.z * p.lifeTime,
        p.lifeTime,
        clamp(0.45 + up / 26, 0.4, 1.35),
      );
    }
  };

  /**
   * Most bubbles leave through a submerged damage point (a flooded breach). Writes one into
   * `out` with a fixed probability; false leaves the caller's hull-wide fallback.
   */
  #pickSubmergedPoint(e: ShipEffectsEmitter, out: Vector3): boolean {
    if (e.pointCount <= 0 || e.aboveCount >= e.pointCount || Math.random() > 0.65) return false;
    const k = Math.floor(Math.random() * e.pointCount);
    if (e.above[k] === 1) return false;
    out.set(
      e.worldPoints[k * 3] ?? 0,
      e.worldPoints[k * 3 + 1] ?? 0,
      e.worldPoints[k * 3 + 2] ?? 0,
    );
    return true;
  }

  /** Writes a random above-water damage point of `e` into `out`; false if none. */
  #pickAbovePoint(e: ShipEffectsEmitter, out: Vector3): boolean {
    if (e.aboveCount <= 0) return false;
    let pick = Math.floor(Math.random() * e.aboveCount);
    for (let k = 0; k < e.pointCount; k++) {
      if (e.above[k] !== 1) continue;
      if (pick-- === 0) {
        out.set(
          e.worldPoints[k * 3] ?? 0,
          e.worldPoints[k * 3 + 1] ?? 0,
          e.worldPoints[k * 3 + 2] ?? 0,
        );
        return true;
      }
    }
    return false;
  }

  /**
   * Weighted pick among above-water burning foci (favours higher-clearance, stronger fires)
   * and returns the chosen point's continuous clearance factor in [0, 1].
   */
  #pickBurningPoint(e: ShipEffectsEmitter, out: Vector3): number {
    if (e.aboveCount <= 0) return 0;
    let total = 0;
    for (let k = 0; k < e.pointCount; k++) {
      if (e.above[k] !== 1) continue;
      total += (e.pointLevel[k] ?? 1) * (e.pointClearance[k] ?? 0);
    }
    if (total <= 0.01) return 0;
    let r = Math.random() * total;
    for (let k = 0; k < e.pointCount; k++) {
      if (e.above[k] !== 1) continue;
      const clearance = e.pointClearance[k] ?? 0;
      const w = (e.pointLevel[k] ?? 1) * clearance;
      r -= w;
      if (r <= 0) {
        out.set(
          e.worldPoints[k * 3] ?? 0,
          e.worldPoints[k * 3 + 1] ?? 0,
          e.worldPoints[k * 3 + 2] ?? 0,
        );
        return clearance;
      }
    }
    return this.#pickAbovePoint(e, out) ? 0.5 : 0;
  }

  /** Per-particle size multiplier: size creation runs right after the position function. */
  #scaleParticle(system: ParticleSystem, scale: number): void {
    system.minScaleX = system.maxScaleX = scale;
    system.minScaleY = scale * (system === this.#spray ? 0.85 : 1);
    system.maxScaleY = scale * (system === this.#spray ? 1.3 : 1);
  }

  #system(
    scene: Scene,
    name: string,
    capacity: number,
    texture: Texture,
    cellSize: number,
  ): ParticleSystem {
    const system = new ParticleSystem(name, capacity, scene);
    system.particleTexture = texture;
    system.emitter = Vector3.Zero();
    system.isLocal = false;
    system.emitRate = 0;
    system.manualEmitCount = 0;
    system.updateSpeed = PARTICLE_STEP_S;
    system.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    system.minEmitPower = 1;
    system.maxEmitPower = 1;
    system.minAngularSpeed = -0.5;
    system.maxAngularSpeed = 0.5;
    system.minInitialRotation = 0;
    system.maxInitialRotation = Math.PI * 2;
    system.renderingGroupId = 1;
    system.applyFog = true;
    system.isAnimationSheetEnabled = true;
    system.spriteCellWidth = cellSize;
    system.spriteCellHeight = cellSize;
    system.startSpriteCellID = 0;
    system.endSpriteCellID = 3;
    system.spriteCellChangeSpeed = 0;
    system.spriteRandomStartCell = true;
    system.startDirectionFunction = keepDirection;
    // Started up front so shaders compile before the first explosion (prewarm).
    system.start();
    this.#systems.push(system);
    this.#queues.set(system, new SpawnQueue());
    return system;
  }

  #texture(scene: Scene, name: string, data: TextureData): Texture {
    const texture = RawTexture.CreateRGBATexture(
      data.data,
      data.width,
      data.height,
      scene,
      true,
      false,
      Texture.TRILINEAR_SAMPLINGMODE,
    );
    texture.name = name;
    texture.hasAlpha = true;
    texture.wrapU = Texture.CLAMP_ADDRESSMODE;
    texture.wrapV = Texture.CLAMP_ADDRESSMODE;
    this.#textures.push(texture);
    return texture;
  }

  /** Colour gradient whose colours are `tints` (mutated later by `applyLighting`). */
  #fade(system: ParticleSystem, tints: Color4[], stops: number[], alphas: number[]): void {
    for (let i = 0; i < stops.length; i++) {
      const tint = tints[i];
      if (!tint) continue;
      tint.a = alphas[i] ?? 0;
      system.addColorGradient(stops[i] ?? 0, tint);
    }
  }
}

function createExplosion(): Explosion {
  return {
    active: false,
    serial: 0,
    x: 0,
    z: 0,
    y: 0,
    hullY: 0,
    impactY: 0,
    depthM: 0,
    draughtM: 5.5,
    severity: 1,
    outX: 1,
    outZ: 0,
    scale: 1,
    seed: 0,
    oily: false,
    deep: false,
    debris: 0,
    ageS: 0,
    lod: 1,
    plumeHeightScale: 1,
    plumeRadiusScale: 1,
    vaporRingScale: 1,
    flashScale: 1,
    fireballScale: 1,
    smokeScale: 1,
    fragmentScale: 1,
    underwaterShockScale: 1,
    bubbleScale: 1,
    spray: 0,
    curtain: 0,
    mist: 0,
    smoke: 0,
    fire: 0,
    embers: 0,
    debrisDone: 0,
    bubbles: 0,
    metalCue: false,
    debrisCue: false,
    displacementCue: false,
    fallCue: false,
  };
}

/** Deterministic pseudo-random fraction in [0, 1) for per-explosion jet variation. */
function fractSin(x: number): number {
  const s = Math.sin(x) * 43758.5453;
  return s - Math.floor(s);
}

function setGradientColors(
  tints: Color4[],
  rgb: ReadonlyArray<readonly [number, number, number]>,
): void {
  for (let i = 0; i < tints.length; i++) {
    const c = rgb[i];
    const tint = tints[i];
    if (c && tint) tint.set(c[0], c[1], c[2], tint.a);
  }
}

/** Direction is written by the position functions (they know the source). */
function keepDirection(): void {}

/** Drops a particle that has no source this frame (budget overflow). */
function kill(p: Particle, out: Vector3): void {
  p.lifeTime = 0;
  out.set(0, -10000, 0);
}
