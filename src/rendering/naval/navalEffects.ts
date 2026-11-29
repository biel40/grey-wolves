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
import { clamp } from '../../simulation/math.ts';
import type { LightingConfig } from '../lighting.ts';
import type { Ocean } from '../ocean.ts';
import type { QualityProfile } from '../quality.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from '../waves.ts';
import {
  NAVAL_FX_CONFIG,
  ballisticLandingS,
  createFoamPatchShape,
  explosionFoamAt,
  flashEnvelope,
  navalLodScale,
  plumeFallS,
  shockRingStrength,
  type FoamPatchShape,
} from './navalFxConfig.ts';
import {
  bubbleAtlas,
  cloudAtlas,
  debrisAtlas,
  flameAtlas,
  sprayAtlas,
  type TextureData,
} from './navalTextures.ts';
import type { ShipClassProfile } from './shipProfiles.ts';
import { WaterPlumes } from './waterPlume.ts';

/** Sound cues raised by naval effects, positioned in world space (consumed by app audio). */
export type NavalSoundKind =
  | 'explosion'
  | 'waterFall'
  | 'splash'
  | 'creak'
  | 'plunge'
  | 'steam'
  | 'torpedoDoorOpen'
  | 'torpedoDoorClose'
  | 'torpedoLaunch';
export type NavalSoundSink = (
  kind: NavalSoundKind,
  x: number,
  y: number,
  z: number,
  intensity: number,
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
  readonly scale: number;
  readonly seed: number;
  readonly debris: number;
  readonly oily: boolean;
  /** Blast against a submerged wreck: a low dome and a bubble boil instead of a column. */
  readonly deep?: boolean;
}

const MAX_DAMAGE_POINTS = 3;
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
const MAX_BURSTS = 12;

export type StructuralBurstKind = 'crack' | 'snap' | 'boilerSteam';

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
  depthM: number;
  outX: number;
  outZ: number;
  scale: number;
  seed: number;
  oily: boolean;
  deep: boolean;
  debris: number;
  ageS: number;
  lod: number;
  /** Emitted so far per layer. */
  spray: number;
  curtain: number;
  mist: number;
  smoke: number;
  fire: number;
  debrisDone: number;
  bubbles: number;
  fallCue: boolean;
}

/** Scheduled secondary splash. `atS` = -1 free, -2 fired this frame (data still in use). */
interface Splash {
  atS: number;
  x: number;
  z: number;
  size: number;
}

/** Ocean foam/ripple patch. Explosion foam ages on its own and outlives its explosion. */
interface FoamSlot {
  owner: 'free' | 'explosion' | 'ship';
  x: number;
  z: number;
  cosH: number;
  sinH: number;
  aspect: number;
  ring: number;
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
  readonly world = new Matrix();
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

  // Owned by NavalEffects.
  active = true;
  readonly worldPoints = new Float32Array(MAX_DAMAGE_POINTS * 3);
  readonly above = new Uint8Array(MAX_DAMAGE_POINTS);
  readonly burning = new Uint8Array(MAX_DAMAGE_POINTS);
  aboveCount = 0;
  smokeCarry = 0;
  fireCarry = 0;
  bubbleCarry = 0;
  seenCreaks = 0;
  seenPlunges = 0;
  steamPoint = 0;
  foamSlot = -1;
  #nextPoint = 0;

  constructor(profile: ShipClassProfile) {
    this.profile = profile;
  }

  /** Adds a fire/smoke source (model space); the oldest of three is replaced. */
  addDamagePoint(localX: number, localY: number, localZ: number): void {
    const i = this.#nextPoint % MAX_DAMAGE_POINTS;
    this.#nextPoint++;
    this.points[i * 3] = localX;
    this.points[i * 3 + 1] = localY;
    this.points[i * 3 + 2] = localZ;
    this.pointCount = Math.min(MAX_DAMAGE_POINTS, this.pointCount + 1);
  }

  /** Forgets damage points and counters (dev reset of a vessel). */
  resetDamage(): void {
    this.pointCount = 0;
    this.#nextPoint = 0;
    this.smoke = this.fire = this.bubbles = this.foam = 0;
    this.creaks = this.plunges = this.seenCreaks = this.seenPlunges = 0;
    this.smokeCarry = this.fireCarry = this.bubbleCarry = 0;
    this.above.fill(0);
    this.burning.fill(0);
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
  readonly #bubbles: ParticleSystem;
  readonly #debris: ParticleSystem;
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
  readonly #flash: PointLight;
  readonly #explosions: Explosion[] = [];
  readonly #splashes: Splash[] = [];
  readonly #bursts: StructuralBurst[] = [];
  readonly #ships: ShipEffectsEmitter[] = [];
  readonly #foam: FoamSlot[] = [];
  readonly #foamA: number[];
  readonly #foamB: number[];
  readonly #foamC: number[];
  readonly #soundKinds: NavalSoundKind[] = [];
  readonly #soundData = new Float32Array(SOUND_QUEUE * 4);
  readonly #tmp = new Vector3();
  // Lighting-dependent particle tints (mutated in place; gradients keep references).
  readonly #waterTint = [new Color4(), new Color4(), new Color4()];
  readonly #mistTint = [new Color4(), new Color4(), new Color4(), new Color4()];
  readonly #smokeTint = [new Color4(), new Color4(), new Color4(), new Color4()];
  readonly #oilTint = [new Color4(), new Color4(), new Color4(), new Color4()];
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
  #cameraX = 0;
  #cameraY = 0;
  #cameraZ = 0;
  #timeS = 0;
  #flashExplosion = -1;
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
    const spray = this.#texture(scene, 'navalSprayAtlas', sprayAtlas());
    const flame = this.#texture(scene, 'navalFlameAtlas', flameAtlas());
    const bubble = this.#texture(scene, 'navalBubbleAtlas', bubbleAtlas());
    const debris = this.#texture(scene, 'navalDebrisAtlas', debrisAtlas());

    const gWater = GRAVITY * cfg.waterGravityScale;
    this.#spray = this.#system(scene, 'navalSpray', cfg.capacity.spray, spray, 64);
    this.#spray.gravity.set(0, -gWater, 0);
    this.#spray.minAngularSpeed = -1.2;
    this.#spray.maxAngularSpeed = 1.2;
    this.#spray.addSizeGradient(0, 1.4, 2.2);
    this.#spray.addSizeGradient(0.35, 2.4, 3.4);
    this.#spray.addSizeGradient(1, 3.2, 4.6);
    this.#fade(this.#spray, this.#waterTint, [0, 0.82, 1], [0.85, 0.7, 0]);
    this.#spray.startPositionFunction = this.#spawnSpray;

    this.#mist = this.#system(scene, 'navalMist', cfg.capacity.mist, cloud, 64);
    this.#mist.gravity.set(0, -0.35, 0);
    this.#mist.minAngularSpeed = -0.25;
    this.#mist.maxAngularSpeed = 0.25;
    this.#mist.addSizeGradient(0, 3, 5);
    this.#mist.addSizeGradient(0.25, 7, 10);
    this.#mist.addSizeGradient(1, 15, 22);
    this.#fade(this.#mist, this.#mistTint, [0, 0.12, 0.55, 1], [0, 0.42, 0.24, 0]);
    this.#mist.startPositionFunction = this.#spawnMist;

    this.#smoke = this.#system(scene, 'navalSmoke', cfg.capacity.smoke, cloud, 64);
    this.#oilSmoke = this.#system(scene, 'navalOilSmoke', cfg.capacity.oilSmoke, cloud, 64);
    for (const [system, tint] of [
      [this.#smoke, this.#smokeTint],
      [this.#oilSmoke, this.#oilTint],
    ] as const) {
      system.gravity.set(0, -0.22, 0);
      system.minAngularSpeed = -0.12;
      system.maxAngularSpeed = 0.12;
      system.addSizeGradient(0, 0.7, 1);
      system.addSizeGradient(0.3, 2, 2.6);
      system.addSizeGradient(1, 4.6, 5.8);
      this.#fade(system, tint, [0, 0.07, 0.45, 1], [0, 0.82, 0.55, 0]);
      system.startPositionFunction = this.#spawnSmoke;
    }

    this.#fire = this.#system(scene, 'navalFire', cfg.capacity.fire, flame, 64);
    this.#fire.blendMode = ParticleSystem.BLENDMODE_ADD;
    this.#fire.billboardMode = ParticleSystem.BILLBOARDMODE_Y;
    this.#fire.addSizeGradient(0, 0.7, 1);
    this.#fire.addSizeGradient(0.35, 1.1, 1.4);
    this.#fire.addSizeGradient(1, 0.3, 0.5);
    this.#fire.addColorGradient(0, new Color4(1, 0.86, 0.55, 0));
    this.#fire.addColorGradient(0.08, new Color4(1, 0.72, 0.3, 0.95));
    this.#fire.addColorGradient(0.45, new Color4(0.95, 0.36, 0.08, 0.7));
    this.#fire.addColorGradient(1, new Color4(0.25, 0.05, 0.01, 0));
    this.#fire.startPositionFunction = this.#spawnFire;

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

    this.#plumes = new WaterPlumes(scene, cfg.maxExplosions * 2, lighting);

    const flash = new PointLight('navalFlash', Vector3.Zero(), scene);
    flash.falloffType = Light.FALLOFF_STANDARD;
    flash.range = cfg.flashRangeM;
    flash.diffuse = new Color3(1, 0.62, 0.3);
    flash.specular = new Color3(1, 0.7, 0.4);
    // Always enabled (intensity 0 when idle) so lit materials never recompile mid-battle.
    flash.intensity = 0;
    this.#flash = flash;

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
        ageS: 0,
        scale: 1,
        shape: createFoamPatchShape(),
      });
    }
    this.#foamA = Array.from({ length: cfg.maxFoamPatches * 4 }, () => 0);
    this.#foamB = Array.from({ length: cfg.maxFoamPatches * 4 }, () => 0);
    this.#foamC = Array.from({ length: cfg.maxFoamPatches * 4 }, () => 0);
    ocean.bindNavalPatches(this.#foamA, this.#foamB, this.#foamC);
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
    let n = 0;
    for (const system of this.#systems) n += system.getActiveCount();
    return n;
  }

  /** Column instances drawn this frame (core + mist shells). */
  get plumeInstances(): number {
    return this.#plumes.count;
  }

  setQuality(profile: QualityProfile): void {
    this.#quality = profile.navalFxScale;
    this.#lodDistanceScale = profile.lodDistanceScale;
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
    this.#plumes.applyLighting(lighting);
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
    ex.hullY = Math.max(ex.y, options.hullY);
    ex.depthM = Math.max(0.5, options.depthM);
    const outLen = Math.hypot(options.outX, options.outZ) || 1;
    ex.outX = options.outX / outLen;
    ex.outZ = options.outZ / outLen;
    ex.scale = clamp(options.scale, 0.2, 3);
    ex.seed = (options.seed % 997) + 0.5;
    ex.oily = options.oily;
    ex.deep = options.deep ?? false;
    ex.debris = ex.deep ? 0 : options.debris;
    ex.ageS = 0;
    ex.spray = ex.curtain = ex.mist = ex.smoke = ex.fire = ex.debrisDone = ex.bubbles = 0;
    ex.fallCue = false;
    ex.lod = navalLodScale(this.#distanceTo(ex.x, ex.y, ex.z), this.#lodDistanceScale);
    const foamSlot = this.#claimFoam('explosion');
    const f = this.#foam[foamSlot];
    if (f) {
      f.x = ex.x;
      f.z = ex.z;
      f.cosH = 1;
      f.sinH = 0;
      f.aspect = 1;
      f.ageS = 0;
      f.scale = ex.scale * (ex.deep ? 0.7 : 1);
    }
    if (!ex.deep) this.#flashExplosion = this.#explosions.indexOf(ex);
    this.#cue('explosion', ex.x, ex.hullY, ex.z, ex.deep ? 0.6 * ex.scale : ex.scale);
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

  /** Releases every explosion, splash and particle (dev reset; ship emitters stay). */
  clear(): void {
    for (const ex of this.#explosions) if (ex.active) this.#endExplosion(ex);
    for (const s of this.#splashes) s.atS = -1;
    for (const b of this.#bursts) b.active = false;
    for (const system of this.#systems) system.reset();
    this.#flash.intensity = 0;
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
  update(timeS: number, simDtS: number, cameraPos: Vector3): void {
    if (this.#disposed) return;
    this.#timeS = timeS;
    this.#cameraX = cameraPos.x;
    this.#cameraY = cameraPos.y;
    this.#cameraZ = cameraPos.z;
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
      if (ex.ageS >= this.#cfg.explosionLifeS * Math.sqrt(ex.scale)) {
        this.#endExplosion(ex);
        continue;
      }
      ex.y = sampleWaveHeight(ex.x, ex.z, timeS, this.#waves);
      ex.lod = navalLodScale(this.#distanceTo(ex.x, ex.y, ex.z), this.#lodDistanceScale);
      if (running) this.#emitExplosion(ex, i);
      const glow = ex.deep ? 0 : flashEnvelope(ex.ageS);
      if (i === this.#flashExplosion) flash = glow;
      this.#pushPlume(ex, glow);
    }
    if (running) {
      this.#emitSplashes();
      this.#emitBursts();
      this.#emitShips(simDtS);
    }
    this.#updateFlash(flash);
    this.#updateFoam(running ? simDtS : 0);
    for (const [system, queue] of this.#queues) system.manualEmitCount = queue.total;
    const scene = this.#scene;
    this.#plumes.end(cameraPos, scene.fogColor, scene.fogDensity);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const system of this.#systems) system.dispose(false);
    for (const texture of this.#textures) texture.dispose();
    this.#systems.length = 0;
    this.#plumes.dispose();
    this.#flash.dispose();
    this.#ships.length = 0;
  }

  // --- emission ---------------------------------------------------------------------------

  #emitExplosion(ex: Explosion, index: number): void {
    const cfg = this.#cfg;
    const q = this.#quality * ex.lod;
    const s = ex.scale;
    const stretch = Math.sqrt(s);
    const t = ex.ageS;
    const deep = ex.deep ? 0.25 : 1;

    // Thrown water: front-loaded burst, then the collapsing crown sheds a curtain.
    const sprayTotal = cfg.sprayCount * s * q * deep;
    const sprayT = clamp(t / (cfg.sprayBurstS * stretch), 0, 1);
    ex.spray = this.#queueUpTo(
      this.#spray,
      K_EXPLOSION,
      index,
      sprayTotal * (1 - (1 - sprayT) ** 2),
      ex.spray,
    );
    const fall = plumeFallS(s);
    const curtainT = clamp((t - fall * 0.35) / (fall * 0.45), 0, 1);
    ex.curtain = this.#queueUpTo(
      this.#spray,
      K_EXPLOSION + 8,
      index,
      sprayTotal * 0.45 * curtainT,
      ex.curtain,
    );
    if (!ex.fallCue && t >= fall * 0.42 && !ex.deep) {
      ex.fallCue = true;
      this.#cue('waterFall', ex.x, ex.y + 4, ex.z, s);
    }

    const mistT = clamp(t / (cfg.mistS * stretch), 0, 1);
    ex.mist = this.#queueUpTo(
      this.#mist,
      K_EXPLOSION,
      index,
      cfg.mistCount * s * q * deep * mistT,
      ex.mist,
    );

    const smokeSystem = ex.oily ? this.#oilSmoke : this.#smoke;
    const smokeT = clamp(t / (cfg.smokeS * stretch), 0, 1);
    ex.smoke = this.#queueUpTo(
      smokeSystem,
      K_EXPLOSION,
      index,
      cfg.smokeCount * s * q * deep * Math.sqrt(smokeT),
      ex.smoke,
    );

    const fireT = clamp(t / 0.5, 0, 1);
    ex.fire = this.#queueUpTo(
      this.#fire,
      K_EXPLOSION,
      index,
      cfg.fireCount * s * q * deep * (ex.oily ? 1.8 : 1) * (1 - (1 - fireT) ** 3),
      ex.fire,
    );

    const debrisT = clamp(t / 0.15, 0, 1);
    ex.debrisDone = this.#queueUpTo(
      this.#debris,
      K_EXPLOSION,
      index,
      ex.debris * q * debrisT,
      ex.debrisDone,
    );

    const bubbleT = clamp(t / 1.6, 0, 1);
    ex.bubbles = this.#queueUpTo(
      this.#bubbles,
      K_EXPLOSION,
      index,
      cfg.bubbleCount * s * this.#quality * (ex.deep ? 2.5 : 1) * (1 - (1 - bubbleT) ** 3),
      ex.bubbles,
    );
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
      this.#queue(this.#spray).push(K_SPLASH, i, Math.max(1, n * sp.size * lod));
      if (sp.size > 0.6) this.#queue(this.#mist).push(K_SPLASH, i, 1);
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
      const lod = navalLodScale(this.#distanceTo(b.x, b.y, b.z), this.#lodDistanceScale);
      const q = this.#quality * lod * intensity;
      if (b.kind === 'boilerSteam') {
        this.#queue(this.#mist).push(K_BURST, i, Math.max(4, 34 * q));
        this.#queue(this.#bubbles).push(K_BURST, i, Math.max(6, 55 * q));
        this.#cue('steam', b.x, b.y, b.z, Math.min(1.4, intensity));
      } else if (b.kind === 'snap') {
        this.#queue(this.#smoke).push(K_BURST, i, Math.max(3, 20 * q));
        this.#queue(this.#mist).push(K_BURST, i, Math.max(3, 18 * q));
        this.#queue(this.#bubbles).push(K_BURST, i, Math.max(8, 90 * q));
        this.#queue(this.#debris).push(K_BURST, i, Math.max(2, 18 * q));
        this.#cue('creak', b.x, b.y, b.z, Math.min(1.3, intensity));
        this.#cue('plunge', b.x, 0, b.z, Math.min(1.1, intensity * 0.85));
      } else {
        this.#queue(this.#smoke).push(K_BURST, i, Math.max(2, 10 * q));
        this.#queue(this.#debris).push(K_BURST, i, Math.max(1, 10 * q));
        this.#queue(this.#bubbles).push(K_BURST, i, Math.max(4, 30 * q));
        this.#cue('creak', b.x, b.y, b.z, Math.min(1.2, intensity));
      }
    }
  }

  #emitShips(dtS: number): void {
    const amb = this.ambience;
    amb.fire = 0;
    amb.bubbles = 0;
    for (let s = 0; s < this.#ships.length; s++) {
      const e = this.#ships[s];
      if (!e?.active) continue;
      const p = e.profile;
      const lod = navalLodScale(this.#distanceTo(e.foamX, 0, e.foamZ), this.#lodDistanceScale);
      const q = this.#quality * lod;

      // Damage points: smoke and fire only above water; a burning point going under steams.
      e.aboveCount = 0;
      for (let k = 0; k < e.pointCount; k++) {
        Vector3.TransformCoordinatesFromFloatsToRef(
          e.points[k * 3] ?? 0,
          e.points[k * 3 + 1] ?? 0,
          e.points[k * 3 + 2] ?? 0,
          e.world,
          this.#tmp,
        );
        e.worldPoints[k * 3] = this.#tmp.x;
        e.worldPoints[k * 3 + 1] = this.#tmp.y;
        e.worldPoints[k * 3 + 2] = this.#tmp.z;
        const surface = sampleWaveHeight(this.#tmp.x, this.#tmp.z, this.#timeS, this.#waves);
        const above = this.#tmp.y > surface + 0.4 ? 1 : 0;
        if (!above && e.burning[k] === 1) {
          e.steamPoint = k;
          this.#queue(this.#mist).push(K_STEAM, s, 10 * this.#quality + 2);
          this.#cue('steam', this.#tmp.x, surface, this.#tmp.z, 0.8);
        }
        e.above[k] = above;
        e.burning[k] = above && e.fire > 0.2 ? 1 : 0;
        if (above) e.aboveCount++;
      }
      if (e.aboveCount > 0) {
        e.smokeCarry += p.smoke.rate * e.smoke * e.aboveCount * q * dtS;
        e.fireCarry += p.smoke.fireRate * e.fire * e.aboveCount * q * dtS;
        const smokeN = Math.floor(e.smokeCarry);
        const fireN = Math.floor(e.fireCarry);
        e.smokeCarry -= smokeN;
        e.fireCarry -= fireN;
        this.#queue(p.smoke.oily ? this.#oilSmoke : this.#smoke).push(K_SHIP, s, smokeN);
        this.#queue(this.#fire).push(K_SHIP, s, fireN);
      } else {
        e.smokeCarry = e.fireCarry = 0;
      }

      if (e.aboveCount > 0 && e.fire > amb.fire) {
        amb.fire = e.fire;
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

      e.bubbleCarry += p.bubbleRate * e.bubbles * this.#quality * dtS;
      const bubbleN = Math.floor(e.bubbleCarry);
      e.bubbleCarry -= bubbleN;
      this.#queue(this.#bubbles).push(K_SHIP, s, bubbleN);

      if (e.plunges > e.seenPlunges) {
        e.seenPlunges = e.plunges;
        this.#queue(this.#bubbles).push(K_PLUNGE, s, 260 * this.#quality);
        this.#queue(this.#mist).push(K_PLUNGE, s, 14 * this.#quality);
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
  }

  #pushPlume(ex: Explosion, glow: number): void {
    const cfg = this.#cfg;
    const apex = cfg.plumeHeightM * ex.scale * (ex.deep ? 0.22 : 1);
    const radius = cfg.plumeRadiusM * ex.scale * (ex.deep ? 1.6 : 1);
    if (ex.ageS > plumeFallS(ex.scale) * 2.2 + 2) return;
    const lean = ex.deep ? 0 : 0.14;
    this.#plumes.push(
      ex.x,
      ex.y,
      ex.z,
      ex.ageS,
      apex,
      radius,
      ex.seed,
      0,
      glow,
      ex.outX * lean,
      ex.outZ * lean,
    );
    this.#plumes.push(
      ex.x,
      ex.y,
      ex.z,
      ex.ageS * 0.97,
      apex * 0.9,
      radius,
      ex.seed + 3.7,
      1,
      glow * 0.4,
      ex.outX * lean * 1.4,
      ex.outZ * lean * 1.4,
    );
  }

  #updateFlash(envelope: number): void {
    const ex = this.#explosions[this.#flashExplosion];
    if (!ex?.active || envelope <= 0.001) {
      this.#flash.intensity = 0;
      this.#ocean.setNavalFlash(0, 0, 0, 0);
      return;
    }
    const s = Math.sqrt(ex.scale);
    this.#flash.position.set(ex.x + ex.outX * 4, ex.hullY + 3, ex.z + ex.outZ * 4);
    this.#flash.range = this.#cfg.flashRangeM * s;
    this.#flash.intensity = this.#cfg.flashIntensity * envelope * s;
    this.#ocean.setNavalFlash(ex.x, ex.y, ex.z, envelope * s);
  }

  #updateFoam(dtS: number): void {
    for (let i = 0; i < this.#foam.length; i++) {
      const f = this.#foam[i];
      if (!f) continue;
      const o = i * 4;
      if (f.owner === 'explosion') {
        // Explosion foam ages on its own and lingers long after the blast.
        f.ageS += dtS;
        explosionFoamAt(f.ageS, f.scale, f.shape);
        f.ring = shockRingStrength(f.ageS);
        if (f.shape.intensity <= 0 && f.ageS > 1) this.#releaseFoam(i);
      }
      if (f.owner === 'free') {
        this.#foamA[o + 3] = 0;
        this.#foamB[o + 3] = 0;
        this.#foamC[o + 3] = 0;
        continue;
      }
      const shape = f.shape;
      this.#foamA[o] = f.x;
      this.#foamA[o + 1] = f.z;
      this.#foamA[o + 2] = shape.radiusM;
      this.#foamA[o + 3] = shape.intensity;
      this.#foamB[o] = shape.ringM;
      this.#foamB[o + 1] = shape.ringWidthM;
      this.#foamB[o + 2] = shape.rippleM;
      this.#foamB[o + 3] = shape.rippleAmp;
      this.#foamC[o] = f.cosH;
      this.#foamC[o + 1] = f.sinH;
      this.#foamC[o + 2] = f.aspect;
      this.#foamC[o + 3] = f.ring;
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
    const s = ex.scale;
    const a = Math.random() * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    let up: number;
    let side: number;
    if (kind === K_EXPLOSION) {
      // Burst from the base of the column, biased up and away from the hull.
      const r = this.#cfg.plumeRadiusM * s * Math.sqrt(Math.random()) * 0.85;
      out.set(ex.x + ca * r, ex.y + Math.random() * 1.5, ex.z + sa * r);
      const apex = this.#cfg.plumeHeightM * s * (ex.deep ? 0.25 : 1);
      // The column mesh carries the mass; thrown water forms a lower, falling fringe.
      up = Math.sqrt(2 * g * apex) * (0.15 + 0.6 * Math.random() ** 0.8);
      side = (1.2 + Math.random() * 4.5) * Math.sqrt(s);
    } else {
      // The crown sheds water outward as the column collapses.
      const apex = this.#cfg.plumeHeightM * s;
      const h = apex * (0.25 + 0.6 * Math.random());
      const r = this.#cfg.plumeRadiusM * s * (1.2 + Math.random() * 1.4);
      out.set(ex.x + ca * r, ex.y + h, ex.z + sa * r);
      up = -1 + Math.random() * 4;
      side = (1 + Math.random() * 3.5) * Math.sqrt(s);
    }
    const lean = up * 0.12;
    p.direction.set(ca * side + ex.outX * lean, up, sa * side + ex.outZ * lean);
    const height = out.y - ex.y;
    p.lifeTime = ballisticLandingS(up, height, g);
    const lodBoost = 1 / Math.sqrt(Math.max(0.25, ex.lod));
    this.#scaleParticle(this.#spray, (0.8 + Math.random() * 0.9) * Math.sqrt(s) * lodBoost);
    // A share of the thrown water raises secondary splashes where it lands.
    if (++this.#sprayCounter % 9 === 0) {
      this.#scheduleSplash(
        out.x + p.direction.x * p.lifeTime,
        out.z + p.direction.z * p.lifeTime,
        p.lifeTime,
        clamp(0.4 + up / 30, 0.3, 1.4),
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
      const s = ex.scale;
      const apex = cfg.plumeHeightM * s * (ex.deep ? 0.25 : 1);
      const g = GRAVITY * cfg.waterGravityScale;
      const v0 = Math.sqrt(2 * g * apex);
      const top = Math.max(2, Math.min(apex, v0 * ex.ageS - 0.5 * g * ex.ageS * ex.ageS));
      const a = Math.random() * Math.PI * 2;
      const r = cfg.plumeRadiusM * s * (0.8 + Math.random() * 1.2) * (1 + ex.ageS * 0.4);
      out.set(ex.x + Math.cos(a) * r, ex.y + top * Math.random() ** 0.8, ex.z + Math.sin(a) * r);
      const outward = 1 + Math.random() * 3;
      p.direction.set(
        Math.cos(a) * outward + cfg.windXMps * wind,
        Math.random() * 1.6,
        Math.sin(a) * outward + cfg.windZMps * wind,
      );
      this.#scaleParticle(this.#mist, Math.sqrt(s) * (0.7 + Math.random() * 0.6));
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
      const spread = isSteam ? 4.5 : 6.0;
      out.set(
        b.x + (Math.random() - 0.5) * spread,
        Math.max(
          sampleWaveHeight(b.x, b.z, this.#timeS, this.#waves) + 0.6,
          b.y + Math.random() * 2,
        ),
        b.z + (Math.random() - 0.5) * spread,
      );
      p.direction.set(
        cfg.windXMps * 0.5 + (Math.random() - 0.5) * 3.5,
        isSteam ? 5.5 + Math.random() * 6.5 : 2.2 + Math.random() * 4.0,
        cfg.windZMps * 0.5 + (Math.random() - 0.5) * 3.5,
      );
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
    // Both smoke systems share this function; the particle knows which one emitted it.
    const system = p.particleSystem === this.#oilSmoke ? this.#oilSmoke : this.#smoke;
    const queue = this.#queue(system);
    const kind = queue.next();
    const cfg = this.#cfg;
    const wind = 0.5 + Math.random() * 0.5;
    if (kind === K_EXPLOSION) {
      const ex = this.#explosions[queue.index];
      if (!ex) {
        kill(p, out);
        return;
      }
      const s = ex.scale;
      const r = 2.5 * s * Math.random();
      const a = Math.random() * Math.PI * 2;
      out.set(
        ex.x - ex.outX * 2 + Math.cos(a) * r,
        ex.hullY + Math.random() * 3,
        ex.z - ex.outZ * 2 + Math.sin(a) * r,
      );
      p.direction.set(
        cfg.windXMps * wind + ex.outX * 1.5 + (Math.random() - 0.5) * 2,
        3 + Math.random() * 5,
        cfg.windZMps * wind + ex.outZ * 1.5 + (Math.random() - 0.5) * 2,
      );
      p.lifeTime = 7 + Math.random() * 7;
      this.#scaleParticle(system, 6 * Math.sqrt(s) * (0.7 + Math.random() * 0.6));
      return;
    }
    if (kind === K_BURST) {
      const b = this.#bursts[queue.index];
      if (!b) {
        kill(p, out);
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
    const jitter = 1.5;
    out.x += (Math.random() - 0.5) * jitter;
    out.y += Math.random() * 1.5;
    out.z += (Math.random() - 0.5) * jitter;
    p.direction.set(
      cfg.windXMps * wind + (Math.random() - 0.5),
      2.4 + Math.random() * 3,
      cfg.windZMps * wind + (Math.random() - 0.5),
    );
    p.lifeTime = 9 + Math.random() * 9;
    this.#scaleParticle(system, e.profile.smoke.sizeM * (0.75 + Math.random() * 0.5));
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
      const s = ex.scale;
      const a = Math.random() * Math.PI * 2;
      const r = 3 * s * Math.random();
      out.set(ex.x + Math.cos(a) * r, ex.hullY + Math.random() * 4 * s, ex.z + Math.sin(a) * r);
      const burst = 2 + Math.random() * 8;
      p.direction.set(
        Math.cos(a) * burst + ex.outX * 4,
        3 + Math.random() * 9,
        Math.sin(a) * burst + ex.outZ * 4,
      );
      p.lifeTime = 0.35 + Math.random() * 0.7;
      this.#scaleParticle(
        this.#fire,
        3.2 * Math.sqrt(s) * (ex.oily ? 1.5 : 1) * (0.7 + Math.random() * 0.6),
      );
      return;
    }
    const e = kind === K_SHIP ? this.#ships[queue.index] : undefined;
    if (!e || !this.#pickAbovePoint(e, out)) {
      kill(p, out);
      return;
    }
    out.x += (Math.random() - 0.5) * 2.5;
    out.z += (Math.random() - 0.5) * 2.5;
    p.direction.set(cfg.windXMps * 0.35, 2 + Math.random() * 3.5, cfg.windZMps * 0.35);
    p.lifeTime = 0.6 + Math.random() * 0.8;
    this.#scaleParticle(this.#fire, e.profile.smoke.fireSizeM * (0.7 + Math.random() * 0.6));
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
    out.set(ex.x - ex.outX * 1.5, ex.hullY + Math.random() * 2, ex.z - ex.outZ * 1.5);
    const up = 6 + Math.random() * 16;
    const side = 2 + Math.random() * 8;
    p.direction.set(
      Math.cos(a) * side + ex.outX * side * 0.6,
      up,
      Math.sin(a) * side + ex.outZ * side * 0.6,
    );
    p.lifeTime = ballisticLandingS(up, out.y - ex.y, GRAVITY);
    this.#scaleParticle(this.#debris, 0.6 + Math.random() * 0.7);
    if (Math.random() < 0.3) {
      this.#scheduleSplash(
        out.x + p.direction.x * p.lifeTime,
        out.z + p.direction.z * p.lifeTime,
        p.lifeTime,
        0.3,
      );
    }
  };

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
    depthM: 0,
    outX: 1,
    outZ: 0,
    scale: 1,
    seed: 0,
    oily: false,
    deep: false,
    debris: 0,
    ageS: 0,
    lod: 1,
    spray: 0,
    curtain: 0,
    mist: 0,
    smoke: 0,
    fire: 0,
    debrisDone: 0,
    bubbles: 0,
    fallCue: false,
  };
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
