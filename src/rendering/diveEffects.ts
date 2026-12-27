import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3, type Matrix } from '@babylonjs/core/Maths/math.vector';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import type { Particle } from '@babylonjs/core/Particles/particle';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
// Side effect: registers the particle effect factory on the engine (tree-shaken Babylon).
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Particles/particleSystemComponent';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../core/lifecycle.ts';
import { atlasToTexture, createUnderwaterBubbleClusterAtlas } from './bubbleTextures.ts';
import type { InterpolatedPose } from './coordinates.ts';
import {
  bowSprayLevel,
  computeDiveEffectLevels,
  createDiveEffectLevels,
  DEFAULT_DIVE_VISUAL_CONFIG,
  hullSubmergenceM,
  stepCasingWater,
  screwWashVelocity,
  softDisc,
  type DiveEffectLevels,
  type DiveVisualConfig,
  wakeFactor,
} from './diveVisuals.ts';
import type { LightingConfig } from './lighting.ts';
import type { QualityProfile } from './quality.ts';
import {
  BOW_TIP_Z,
  deckHalfWidthAtZ,
  deckYAt,
  hullHalfWidth,
  PROPELLERS,
  TOWER,
  vents,
} from './uboat/typeVIIC.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from './waves.ts';

/** Particle budgets per system (pools are allocated once; emission scales with quality). */
const CAPACITY = Object.freeze({ foam: 700, bubbles: 600, spray: 420, runoff: 520, bowSpray: 260 });
/** Stem waterline point watched for slamming (model space), m. */
const STEM_Z = BOW_TIP_Z - 1.5;
/** Cavitation bubbles are a faint share of the bubble budget. */
const CAVITATION_SHARE = 0.72;
const HULL_STATION_STEP_M = 1.4;
const HULL_FORE_Z = 31;
const HULL_AFT_Z = -30;
const TEX_SIZE = 32;
/** Babylon particle time step: ages and velocities in seconds and m/s at 60 fps. */
const PARTICLE_STEP_S = 1 / 60;

/**
 * Pooled, simulation-driven dive effects around the hull: waterline foam and turbulence,
 * rising air bubbles, vent spray plumes and casing runoff. Emission rates come from
 * `computeDiveEffectLevels` (actual depth, vertical speed, ballast rate) and spawn points
 * are placed on the real model geometry and the local wave height, so nothing runs on
 * timers. One update per frame, no per-frame allocations.
 */
export class DiveEffects implements Disposable {
  readonly #cfg: DiveVisualConfig;
  readonly #waves: readonly WaveComponent[];
  readonly #systems: ParticleSystem[] = [];
  readonly #foam: ParticleSystem;
  readonly #bubbles: ParticleSystem;
  readonly #spray: ParticleSystem;
  readonly #runoff: ParticleSystem;
  readonly #bowSpray: ParticleSystem;
  readonly #emitter: AbstractMesh;
  readonly #textures: Texture[] = [];
  readonly #levels = createDiveEffectLevels();
  /** Hull stations: z, waterline half-breadth, deck half-breadth, deck height (model space). */
  readonly #hull: Float32Array;
  /** Casing free-flooding holes / vents: x, y, z (model space). */
  readonly #vents: Float32Array;
  readonly #tmp = new Vector3();
  #scale = 1;
  #enabled = true;
  #timeS = 0;
  #submergence = 0;
  #casingWater = 0;
  /** Share of new bubbles that come from the screws (cavitation) rather than the vents. */
  #screwBubbleShare = 0;
  #washLoad = 0;
  #stemFreeboardM = Number.NaN;
  #stemTimeS = 0;
  #disposed = false;

  constructor(
    scene: Scene,
    emitter: AbstractMesh,
    profile: QualityProfile,
    lighting: LightingConfig,
    cfg: DiveVisualConfig = DEFAULT_DIVE_VISUAL_CONFIG,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
  ) {
    this.#cfg = cfg;
    this.#waves = waves;
    this.#emitter = emitter;
    this.#hull = buildHullStations();
    this.#vents = buildVentPoints();

    const disc = this.#texture(scene, 'diveSoftDisc', softDisc);
    const clusters = atlasToTexture(
      'diveBubbleClusters',
      createUnderwaterBubbleClusterAtlas(64, 4411),
      scene,
    );
    this.#textures.push(clusters);

    this.#foam = this.#system(scene, 'diveFoam', CAPACITY.foam, emitter, disc);
    this.#foam.minLifeTime = 1.6;
    this.#foam.maxLifeTime = 3.2;
    this.#foam.minSize = 0.6;
    this.#foam.maxSize = 1.8;
    this.#foam.addSizeGradient(0, 0.5);
    this.#foam.addSizeGradient(1, 1.4);
    this.#foam.startPositionFunction = this.#spawnFoam;

    this.#bubbles = this.#system(scene, 'diveBubbles', CAPACITY.bubbles, emitter, clusters);
    this.#bubbles.isAnimationSheetEnabled = true;
    this.#bubbles.spriteCellWidth = 64;
    this.#bubbles.spriteCellHeight = 64;
    // Skip the single air pockets. Each cluster keeps its shape throughout its life.
    this.#bubbles.startSpriteCellID = 3;
    this.#bubbles.endSpriteCellID = 15;
    this.#bubbles.spriteRandomStartCell = true;
    this.#bubbles.spriteCellChangeSpeed = 0;
    this.#bubbles.maxInitialRotation = Math.PI * 2;
    this.#bubbles.minAngularSpeed = -1.4;
    this.#bubbles.maxAngularSpeed = 1.4;
    this.#bubbles.minLifeTime = 2;
    this.#bubbles.maxLifeTime = 9;
    this.#bubbles.minSize = 0.065;
    this.#bubbles.maxSize = 0.26;
    this.#bubbles.startPositionFunction = this.#spawnBubble;

    this.#spray = this.#system(scene, 'diveVentSpray', CAPACITY.spray, emitter, disc);
    this.#spray.minLifeTime = 0.7;
    this.#spray.maxLifeTime = 1.5;
    this.#spray.minSize = 0.25;
    this.#spray.maxSize = 0.8;
    this.#spray.addSizeGradient(0, 0.6);
    this.#spray.addSizeGradient(1, 2.2);
    this.#spray.gravity.set(0, -9.81, 0);
    this.#spray.startPositionFunction = this.#spawnSpray;

    this.#runoff = this.#system(scene, 'diveRunoff', CAPACITY.runoff, emitter, disc);
    this.#runoff.minLifeTime = 0.5;
    this.#runoff.maxLifeTime = 1.1;
    this.#runoff.minSize = 0.08;
    this.#runoff.maxSize = 0.26;
    this.#runoff.gravity.set(0, -9.81, 0);
    this.#runoff.startPositionFunction = this.#spawnRunoff;

    this.#bowSpray = this.#system(scene, 'diveBowSpray', CAPACITY.bowSpray, emitter, disc);
    this.#bowSpray.minLifeTime = 0.6;
    this.#bowSpray.maxLifeTime = 1.3;
    this.#bowSpray.minSize = 0.3;
    this.#bowSpray.maxSize = 1.1;
    this.#bowSpray.addSizeGradient(0, 0.5);
    this.#bowSpray.addSizeGradient(1, 2.4);
    this.#bowSpray.gravity.set(0, -9.81, 0);
    this.#bowSpray.startPositionFunction = this.#spawnBowSpray;

    this.setQuality(profile);
    this.applyLighting(lighting);
  }

  /** Current effect intensities (for diagnostics and tests). */
  get levels(): Readonly<DiveEffectLevels> {
    return this.#levels;
  }

  /** Live particles across all dive systems. */
  get activeParticles(): number {
    let count = 0;
    for (const system of this.#systems) count += system.getActiveCount();
    return count;
  }

  setQuality(profile: QualityProfile): void {
    this.#scale = profile.diveEffectsScale;
    this.#enabled = profile.diveEffectsScale > 0;
    if (!this.#enabled) this.reset();
  }

  applyLighting(lighting: LightingConfig): void {
    const foam = lighting.foamColor;
    const water = lighting.underwaterFog;
    setFade(this.#foam, foam.r, foam.g, foam.b, 0.55);
    setFade(this.#spray, foam.r, foam.g, foam.b, 0.5);
    setFade(this.#bowSpray, foam.r, foam.g, foam.b, 0.55);
    setFade(this.#runoff, foam.r * 0.92, foam.g * 0.95, foam.b, 0.65);
    setFade(this.#bubbles, 0.55 + water.r, 0.65 + water.g, 0.7 + water.b, 0.6);
  }

  /** Drops every live particle and the held casing water (restart, quality off). */
  reset(): void {
    for (const system of this.#systems) {
      system.emitRate = 0;
      system.reset();
    }
    this.#casingWater = 0;
    this.#stemFreeboardM = Number.NaN;
  }

  update(pose: InterpolatedPose, timeS: number, simDtS: number): void {
    if (this.#disposed) return;
    const step = simDtS > 0 ? PARTICLE_STEP_S : 0;
    for (const system of this.#systems) system.updateSpeed = step;
    if (!this.#enabled) return;

    this.#timeS = timeS;
    this.#submergence = hullSubmergenceM(pose.depthM);
    this.#casingWater = stepCasingWater(this.#casingWater, this.#submergence, simDtS, this.#cfg);
    const levels = computeDiveEffectLevels(pose, this.#casingWater, this.#levels, this.#cfg);
    levels.bowSpray = this.#stemSlam(pose, timeS);
    const scale = simDtS > 0 ? this.#scale : 0;
    const cavitation = levels.cavitation * CAVITATION_SHARE;
    this.#washLoad = Math.sign(pose.shaftRpm) * (0.5 + 0.5 * levels.cavitation);
    const bubbleLevel = levels.bubbles + cavitation;
    this.#screwBubbleShare = bubbleLevel > 0 ? cavitation / bubbleLevel : 0;
    this.#foam.emitRate = this.#cfg.foamRatePerS * levels.foam * scale;
    this.#bubbles.emitRate = this.#cfg.bubbleRatePerS * bubbleLevel * scale;
    this.#bowSpray.emitRate = this.#cfg.bowSprayRatePerS * levels.bowSpray * scale;
    this.#spray.emitRate = this.#cfg.sprayRatePerS * levels.spray * scale;
    this.#runoff.emitRate = this.#cfg.runoffRatePerS * levels.runoff * scale;
  }

  /** Bow spray level from the stem's height above the local sea and how fast it closes. */
  #stemSlam(pose: InterpolatedPose, timeS: number): number {
    const world = this.#emitter.computeWorldMatrix();
    Vector3.TransformCoordinatesFromFloatsToRef(0, 0, STEM_Z, world, this.#tmp);
    const freeboard = this.#tmp.y - sampleWaveHeight(this.#tmp.x, this.#tmp.z, timeS, this.#waves);
    const dt = timeS - this.#stemTimeS;
    const plunge =
      Number.isFinite(this.#stemFreeboardM) && dt > 0 ? (this.#stemFreeboardM - freeboard) / dt : 0;
    this.#stemFreeboardM = freeboard;
    this.#stemTimeS = timeS;
    return bowSprayLevel(
      freeboard,
      plunge,
      pose.speedMps,
      wakeFactor(this.#submergence, this.#cfg),
      this.#cfg,
    );
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const system of this.#systems) system.dispose(false);
    for (const texture of this.#textures) texture.dispose();
    this.#systems.length = 0;
  }

  // --- spawn functions (called by Babylon per new particle; allocation-free) ---------------

  /** Foam on the water surface where the hull (or tower) cuts it, pushed outward. */
  readonly #spawnFoam = (world: Matrix, out: Vector3, particle: Particle): void => {
    const h = this.#submergence;
    const side = Math.random() < 0.5 ? -1 : 1;
    let x: number;
    let z: number;
    if (h > 2.6) {
      // Only the tower crosses the surface.
      z = TOWER.baseAftZ + Math.random() * (TOWER.baseFrontZ - TOWER.baseAftZ);
      x = side * (TOWER.baseHalfWidth + 0.2);
    } else {
      const i = this.#station();
      z = this.#hull[i] ?? 0;
      const awash = Math.min(1, Math.max(0, h / 1.6));
      const half =
        (this.#hull[i + 1] ?? 0) + ((this.#hull[i + 2] ?? 0) - (this.#hull[i + 1] ?? 0)) * awash;
      x = side * (half * Math.random() ** 0.35 + 0.15);
    }
    Vector3.TransformCoordinatesFromFloatsToRef(x, -h, z, world, out);
    out.y = sampleWaveHeight(out.x, out.z, this.#timeS, this.#waves) + 0.06;
    // Outward drift across the surface, mostly horizontal.
    const outward = side * (0.4 + Math.random() * 0.9);
    Vector3.TransformNormalFromFloatsToRef(
      outward,
      0,
      (Math.random() - 0.5) * 0.6,
      world,
      this.#tmp,
    );
    particle.direction.set(this.#tmp.x, 0.05, this.#tmp.z);
  };

  /** Air bubbles from the casing vents and flood ports (or the cavitating screws), rising. */
  readonly #spawnBubble = (world: Matrix, out: Vector3, particle: Particle): void => {
    if (Math.random() < this.#screwBubbleShare) {
      this.#spawnScrewBubble(world, out, particle);
      return;
    }
    const v = this.#vent();
    const keel = Math.random() < 0.35;
    Vector3.TransformCoordinatesFromFloatsToRef(
      (this.#vents[v] ?? 0) * (keel ? 0.55 : 1),
      keel ? -3.2 : (this.#vents[v + 1] ?? 0),
      this.#vents[v + 2] ?? 0,
      world,
      out,
    );
    const rise = 0.6 + Math.random() * 0.7;
    const surface = sampleWaveHeight(out.x, out.z, this.#timeS, this.#waves);
    const depth = surface - out.y;
    // Dies on reaching the surface (or at once if spawned in the air).
    particle.lifeTime = depth > 0.1 ? Math.min(particle.lifeTime, depth / rise) : 0;
    particle.direction.set((Math.random() - 0.5) * 0.25, rise, (Math.random() - 0.5) * 0.25);
  };

  /** Small cavitation bubbles shed from a screw's blade tips, carried along the rotating jet. */
  #spawnScrewBubble(world: Matrix, out: Vector3, particle: Particle): void {
    const side = Math.random() < 0.5 ? -1 : 1;
    const a = Math.random() * Math.PI * 2;
    const r = PROPELLERS.radius * (0.85 + Math.random() * 0.15);
    Vector3.TransformCoordinatesFromFloatsToRef(
      side * PROPELLERS.x + Math.cos(a) * r,
      PROPELLERS.y + Math.sin(a) * r,
      PROPELLERS.z - Math.sign(this.#washLoad) * 0.2,
      world,
      out,
    );
    const surface = sampleWaveHeight(out.x, out.z, this.#timeS, this.#waves);
    const jet = particle.direction;
    screwWashVelocity(
      side,
      this.#washLoad * (0.65 + 0.35 * Math.random()),
      Math.cos(a),
      Math.sin(a),
      jet,
    );
    Vector3.TransformNormalFromFloatsToRef(jet.x, jet.y, jet.z, world, this.#tmp);
    jet.copyFrom(this.#tmp);
    jet.y += 0.18 + Math.random() * 0.22;
    const depth = surface - out.y;
    particle.lifeTime =
      depth < 0.2 ? 0 : Math.min(0.65 + Math.random() * 1.1, depth / Math.max(0.01, jet.y));
  }

  /** Sea thrown up and outward from the stem as it slams into a wave. */
  readonly #spawnBowSpray = (world: Matrix, out: Vector3, particle: Particle): void => {
    const side = Math.random() < 0.5 ? -1 : 1;
    const z = STEM_Z - Math.random() * 6;
    Vector3.TransformCoordinatesFromFloatsToRef(
      side * (hullHalfWidth(z, 0) + 0.1),
      0,
      z,
      world,
      out,
    );
    out.y = sampleWaveHeight(out.x, out.z, this.#timeS, this.#waves) + 0.1;
    Vector3.TransformNormalFromFloatsToRef(
      side * (1 + Math.random() * 2),
      0,
      0.4 + Math.random() * 1.2,
      world,
      this.#tmp,
    );
    particle.direction.set(this.#tmp.x, 2.5 + Math.random() * 3.5, this.#tmp.z);
  };

  /** Air and spray blasting up from the casing vents while the tanks vent near the surface. */
  readonly #spawnSpray = (world: Matrix, out: Vector3, particle: Particle): void => {
    const v = this.#vent();
    const x = this.#vents[v] ?? 0;
    Vector3.TransformCoordinatesFromFloatsToRef(
      x,
      (this.#vents[v + 1] ?? 0) + 0.2,
      this.#vents[v + 2] ?? 0,
      world,
      out,
    );
    const up = 2.2 + Math.random() * 3.2;
    Vector3.TransformNormalFromFloatsToRef(
      Math.sign(x) * (0.3 + Math.random() * 0.8),
      0,
      0,
      world,
      this.#tmp,
    );
    particle.direction.set(this.#tmp.x, up, this.#tmp.z);
  };

  /** Water pouring from the limber holes and deck edge once the casing clears the surface. */
  readonly #spawnRunoff = (world: Matrix, out: Vector3, particle: Particle): void => {
    const deckEdge = Math.random() < 0.4;
    let x: number;
    let y: number;
    let z: number;
    if (deckEdge) {
      const i = this.#station();
      const side = Math.random() < 0.5 ? -1 : 1;
      z = this.#hull[i] ?? 0;
      x = side * (this.#hull[i + 2] ?? 0);
      y = this.#hull[i + 3] ?? 0;
    } else {
      const v = this.#vent();
      x = this.#vents[v] ?? 0;
      y = this.#vents[v + 1] ?? 0;
      z = this.#vents[v + 2] ?? 0;
    }
    Vector3.TransformCoordinatesFromFloatsToRef(x, y, z, world, out);
    const surface = sampleWaveHeight(out.x, out.z, this.#timeS, this.#waves);
    if (out.y < surface + 0.05) {
      particle.lifeTime = 0; // that outlet is still under water
      particle.size = 0;
    }
    Vector3.TransformNormalFromFloatsToRef(
      Math.sign(x) * (0.5 + Math.random() * 1.1),
      -0.2,
      0,
      world,
      this.#tmp,
    );
    particle.direction.copyFrom(this.#tmp);
  };

  #station(): number {
    const count = this.#hull.length / 4;
    return Math.min(count - 1, Math.floor(Math.random() * count)) * 4;
  }

  #vent(): number {
    const count = this.#vents.length / 3;
    return Math.min(count - 1, Math.floor(Math.random() * count)) * 3;
  }

  #system(
    scene: Scene,
    name: string,
    capacity: number,
    emitter: AbstractMesh,
    texture: Texture,
  ): ParticleSystem {
    const system = new ParticleSystem(name, capacity, scene);
    system.particleTexture = texture;
    system.emitter = emitter;
    system.isLocal = false;
    system.emitRate = 0;
    system.updateSpeed = PARTICLE_STEP_S;
    system.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    system.minEmitPower = 1;
    system.maxEmitPower = 1;
    system.minAngularSpeed = -0.6;
    system.maxAngularSpeed = 0.6;
    system.startDirectionFunction = keepDirection;
    system.start();
    this.#systems.push(system);
    return system;
  }

  #texture(scene: Scene, name: string, shape: (u: number, v: number) => number): Texture {
    const data = new Uint8Array(TEX_SIZE * TEX_SIZE * 4);
    for (let y = 0; y < TEX_SIZE; y++) {
      for (let x = 0; x < TEX_SIZE; x++) {
        const u = ((x + 0.5) / TEX_SIZE) * 2 - 1;
        const v = ((y + 0.5) / TEX_SIZE) * 2 - 1;
        const o = (y * TEX_SIZE + x) * 4;
        data[o] = 255;
        data[o + 1] = 255;
        data[o + 2] = 255;
        data[o + 3] = Math.round(255 * Math.min(1, Math.max(0, shape(u, v))));
      }
    }
    const texture = RawTexture.CreateRGBATexture(
      data,
      TEX_SIZE,
      TEX_SIZE,
      scene,
      true,
      false,
      Texture.TRILINEAR_SAMPLINGMODE,
    );
    texture.name = name;
    texture.hasAlpha = true;
    this.#textures.push(texture);
    return texture;
  }
}

/** Direction is written by the position functions (they know the spawn point). */
function keepDirection(): void {}

/** Colour fades in, then out over the particle's life (age-ratio based, life-independent). */
function setFade(system: ParticleSystem, r: number, g: number, b: number, alpha: number): void {
  system.removeColorGradient(0);
  system.removeColorGradient(0.15);
  system.removeColorGradient(1);
  system.addColorGradient(0, new Color4(r, g, b, 0));
  system.addColorGradient(0.15, new Color4(r, g, b, alpha));
  system.addColorGradient(1, new Color4(r, g, b, 0));
}

function buildHullStations(): Float32Array {
  const count = Math.floor((HULL_FORE_Z - HULL_AFT_Z) / HULL_STATION_STEP_M) + 1;
  const out = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const z = HULL_AFT_Z + i * HULL_STATION_STEP_M;
    out[i * 4] = z;
    out[i * 4 + 1] = hullHalfWidth(z, 0);
    out[i * 4 + 2] = deckHalfWidthAtZ(z);
    out[i * 4 + 3] = deckYAt(z);
  }
  return out;
}

function buildVentPoints(): Float32Array {
  const list = vents();
  const out = new Float32Array(list.length * 3);
  let o = 0;
  for (const vent of list) {
    const side = vent.side === 'starboard' ? 1 : -1;
    out[o++] = side * (hullHalfWidth(vent.z, vent.y) + 0.05);
    out[o++] = vent.y;
    out[o++] = vent.z;
  }
  return out;
}
