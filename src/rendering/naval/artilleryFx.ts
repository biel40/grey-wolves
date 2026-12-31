import { Constants } from '@babylonjs/core/Engines/constants';
import { Light } from '@babylonjs/core/Lights/light';
import { PointLight } from '@babylonjs/core/Lights/pointLight';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3, type Matrix } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Particle } from '@babylonjs/core/Particles/particle';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Particles/particleSystemComponent';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../../core/lifecycle.ts';
import {
  ARTILLERY_SYSTEM_LIMITS,
  computeArtilleryLodScale,
  resolveArtilleryClassProfile,
  type ArtilleryClassProfile,
} from '../../core/navalArtilleryProfiles.ts';
import { classifyShellImpact, type ImpactProfileId } from '../../core/navalImpactRegistry.ts';
import {
  DEFAULT_PROJECTILE_CONFIG,
  interpolateBallisticShell,
  type BallisticShellState,
} from '../../simulation/artilleryProjectiles.ts';
import { clamp } from '../../simulation/math.ts';
import {
  shellPositionAt,
  SUBMARINE_TARGET_ID,
  type ArtilleryEvent,
  type ShellState,
} from '../../simulation/navalArtillery.ts';
import type { ShipClass } from '../../simulation/types.ts';
import type { LightingConfig } from '../lighting.ts';
import type { Ocean } from '../ocean.ts';
import { generateTileableHeightField } from '../proceduralTextures.ts';
import type { QualityProfile } from '../quality.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from '../waves.ts';
import {
  ARTILLERY_FX_CONFIG,
  muzzleCollarEnvelope,
  muzzleCoreEnvelope,
  muzzleLightEnvelope,
  muzzlePlumeEnvelope,
  type ArtilleryFxConfig,
} from './artilleryFxConfig.ts';
import type { NavalEffects, NavalSoundSink } from './navalEffects.ts';
import { blastSmokeAtlas, cloudAtlas, sparkTexture } from './navalTextures.ts';

/** Fills `outPos`/`outDir` (and optional `outVel`) for a mount/barrel's current world muzzle. */
export type MuzzleResolver = (
  shipId: string,
  mountId: string,
  outPos: Vector3,
  outDir: Vector3,
  barrelIndex?: number,
  outVel?: Vector3,
) => boolean;

type ArtillerySoundKind =
  | 'gunFire'
  | 'deckGunFire'
  | 'deckGunReloadOpen'
  | 'deckGunReloadLock'
  | 'deckGunDeploy'
  | 'deckGunDryClick'
  | 'shellSplash'
  | 'shellHit'
  | 'shellHitSuperstructure'
  | 'impactHullLight';

export type ShipShellHitHandler = (event: ArtilleryEvent) => void;
export type SubmarineShellHitHandler = (
  event: ArtilleryEvent,
  profileId: ImpactProfileId,
  severity: number,
) => void;
export type SubmarineNearMissHandler = (event: ArtilleryEvent, intensity: number) => void;

interface FlashSlot {
  readonly node: TransformNode;
  readonly plume: Mesh;
  readonly core: Mesh;
  readonly collar: Mesh;
  readonly lightPos: Vector3;
  active: boolean;
  /** Not drawn yet: its first frame shows the peak, however long that frame is. */
  fresh: boolean;
  ageS: number;
  durationS: number;
  lengthScale: number;
  widthScale: number;
  coreScale: number;
  collarScale: number;
  intensity: number;
  lightIntensity: number;
  lightRangeM: number;
  waterFlashIntensity: number;
  flickerPhase: number;
}

interface Tracer {
  readonly mesh: Mesh;
  shellId: number;
}

/** Billboarded body of one of the player's shells, with the last point of its wake. */
interface OwnShell {
  readonly mesh: Mesh;
  shellId: number;
  seen: boolean;
  wakeX: number;
  wakeY: number;
  wakeZ: number;
}

/** Pre-allocated spawn source for smoke, hot combustion gas and sparks (zero runtime allocs). */
interface BlastSource {
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
  vx: number;
  vy: number;
  vz: number;
  count: number;
  scale: number;
  speedMin: number;
  speedMax: number;
  lifeMin: number;
  lifeMax: number;
  shipInherit: number;
  opacity: number;
}

const PARTICLE_STEP_S = 1 / 60;
const MAX_SOURCES = 28;
const PLUME_CELL_SIZE = 128;
const CORE_TEX_SIZE = 128;
const COLLAR_TEX_SIZE = 128;
const TRACER_TEX_SIZE = 64;
const WIND_SMOKE_X = DEFAULT_PROJECTILE_CONFIG.windX * 0.42;
const WIND_SMOKE_Z = DEFAULT_PROJECTILE_CONFIG.windZ * 0.42;

/**
 * Presentation of naval gunfire, driven strictly by simulation artillery events and shells:
 * - Multi-layer organic muzzle flashes (incandescent white-yellow throat core, 3-plane 4-variant
 *   turbulent yellow-orange directional flame plume, lateral blast shock collar, hot gas cloud
 *   transition and short-lived incandescent sparks — 80–150 ms, zero round spheres).
 * - Volumetric world-space cordite combustion smoke detaching from moving destroyers with
 *   initial ship-velocity inheritance, rapid aerodynamic drag deceleration, wind drift, natural
 *   white-grey variation and multi-salvo accumulation throttling.
 * - Prewarmed pooled dynamic local lighting (up to 2 PointLights + 2 ocean water-flash slots)
 *   illuminating the turret, deck, nearby superstructure, metallic surfaces and surrounding sea,
 *   especially vivid at night without overexposing the scene.
 * - Per-class configurable profiles (G-class, Tribal-class 4.7"/4", Type VIIC 8.8 cm) with
 *   distance LOD and quality-profile budgets. Pooled and allocation-free per frame.
 */
export class ArtilleryEffects implements Disposable {
  readonly #scene: Scene;
  readonly #naval: NavalEffects;
  readonly #ocean: Ocean | null;
  readonly #cfg: ArtilleryFxConfig;
  readonly #waves: readonly WaveComponent[];
  readonly #textures: Texture[] = [];
  readonly #materials: StandardMaterial[] = [];
  readonly #flashes: FlashSlot[] = [];
  readonly #tracers: Tracer[] = [];
  readonly #lights: PointLight[] = [];
  readonly #ownShells: OwnShell[] = [];
  readonly #ownShellMat: StandardMaterial;
  readonly #flakTracerMat: StandardMaterial;
  readonly #wake: ParticleSystem;
  readonly #wakePoints: Float32Array;
  #wakeLen = 0;
  #wakeHead = 0;
  #ownShellAlpha: number;
  #opticMagnification = 1;
  #gunnerView = false;
  readonly #oceanFlashes: number[] = [0, 0, 0, 0, 0, 0, 0, 0];
  readonly #topIndices: number[] = [-1, -1];
  readonly #topScores: number[] = [0, 0];
  readonly #smoke: ParticleSystem;
  readonly #hotGas: ParticleSystem;
  readonly #sparks: ParticleSystem;
  readonly #smokeSources: BlastSource[] = [];
  readonly #hotGasSources: BlastSource[] = [];
  readonly #sparkSources: BlastSource[] = [];
  #smokeLen = 0;
  #smokeHead = 0;
  #hotGasLen = 0;
  #hotGasHead = 0;
  #sparkLen = 0;
  #sparkHead = 0;
  readonly #soundKinds: ArtillerySoundKind[] = [];
  readonly #soundData: number[] = [];
  readonly #soundShipClass: (ShipClass | undefined)[] = [];
  readonly #soundCaliberMm: (number | undefined)[] = [];
  #soundCount = 0;
  readonly #muzzlePos = new Vector3();
  readonly #muzzleDir = new Vector3();
  readonly #muzzleVel = new Vector3();
  readonly #shellPos = { x: 0, y: 0, z: 0 };
  readonly #shellPrev = { x: 0, y: 0, z: 0 };
  readonly #smokeTint: Color4[] = [new Color4(), new Color4(), new Color4(), new Color4()];
  readonly #hotGasTint: Color4[] = [new Color4(), new Color4(), new Color4()];
  readonly #sparkTint: Color4[] = [new Color4(), new Color4(), new Color4()];
  #lastEventId = 0;
  #primed = false;
  #pendingShock = 0;
  #pendingDeckGunKick = 0;
  #quality = 1;
  #maxActiveLights = 2;
  #lightingMode: 'day' | 'dusk' | 'night' = 'dusk';
  #smokeShade = 1;
  #tracerVisibility: number;
  #cameraX = 0;
  #cameraY = 0;
  #cameraZ = 0;
  #simDtS = 0;
  #randSeed = 7919;
  #disposed = false;

  constructor(
    scene: Scene,
    naval: NavalEffects,
    profile: QualityProfile,
    lighting: LightingConfig,
    cfg: ArtilleryFxConfig = ARTILLERY_FX_CONFIG,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
    ocean?: Ocean,
  ) {
    this.#scene = scene;
    this.#naval = naval;
    this.#ocean = ocean ?? null;
    this.#cfg = cfg;
    this.#waves = waves;
    this.#tracerVisibility = cfg.tracerDayVisibility;

    // 1. Procedural high-detail organic textures (built once, shared across all instances).
    const plumeAtlasData = buildMuzzlePlumeAtlas(PLUME_CELL_SIZE, 5107);
    const plumeTex = this.#texture(
      'artilleryPlumeAtlas',
      plumeAtlasData.data,
      plumeAtlasData.width,
      plumeAtlasData.height,
    );
    const coreData = buildMuzzleCoreTexture(CORE_TEX_SIZE, 5213);
    const coreTex = this.#texture('artilleryCore', coreData.data, coreData.width, coreData.height);
    const collarData = buildMuzzleCollarTexture(COLLAR_TEX_SIZE, 5329);
    const collarTex = this.#texture(
      'artilleryCollar',
      collarData.data,
      collarData.width,
      collarData.height,
    );
    const tracerData = buildTracerTexture(TRACER_TEX_SIZE);
    const tracerTex = this.#texture(
      'artilleryTracer',
      tracerData.data,
      tracerData.width,
      tracerData.height,
    );
    const smokeAtlasData = cloudAtlas(128, 4123);
    const smokeTex = this.#texture(
      'artillerySmokeAtlas',
      smokeAtlasData.data,
      smokeAtlasData.width,
      smokeAtlasData.height,
    );
    const hotGasData = blastSmokeAtlas(128, 4619);
    const hotGasTex = this.#texture(
      'artilleryHotGasAtlas',
      hotGasData.data,
      hotGasData.width,
      hotGasData.height,
    );
    const sparkData = sparkTexture(64);
    const sparkTex = this.#texture(
      'artillerySpark',
      sparkData.data,
      sparkData.width,
      sparkData.height,
    );

    // Shared materials (warm natural WWII cordite combustion palette — never oversaturated sci-fi).
    const plumeMat = this.#additive('artilleryPlumeMat', plumeTex, new Color3(1.0, 0.72, 0.28));
    const coreMat = this.#additive('artilleryCoreMat', coreTex, new Color3(1.0, 0.96, 0.8));
    const collarMat = this.#additive('artilleryCollarMat', collarTex, new Color3(1.0, 0.82, 0.42));
    const tracerMat = this.#additive('artilleryTracerMat', tracerTex, new Color3(1.0, 0.68, 0.34));

    // 2. Pooled multi-layer muzzle flash slots (4 atlas variants distributed across the pool).
    for (let i = 0; i < cfg.maxFlashes; i++) {
      const node = new TransformNode(`artilleryFlash_${i}`, scene);
      node.rotationQuaternion = null;

      const plume = starPlumeMesh(
        `artilleryFlashPlume_${i}`,
        scene,
        cfg.flashWidthM,
        cfg.flashLengthM,
        i % 4,
      );
      plume.material = plumeMat;
      plume.parent = node;

      const core = irregularCoreMesh(`artilleryFlashCore_${i}`, scene, cfg.flashCoreM);
      core.material = coreMat;
      core.parent = node;

      const collar = blastCollarMesh(`artilleryFlashCollar_${i}`, scene, cfg.flashCollarM);
      collar.material = collarMat;
      collar.parent = node;

      for (const m of [plume, core, collar]) {
        m.isPickable = false;
        m.renderingGroupId = 1;
        m.setEnabled(false);
      }

      this.#flashes.push({
        node,
        plume,
        core,
        collar,
        lightPos: new Vector3(),
        active: false,
        fresh: false,
        ageS: 0,
        durationS: cfg.flashLifeS,
        lengthScale: 1,
        widthScale: 1,
        coreScale: 1,
        collarScale: 1,
        intensity: 1,
        lightIntensity: cfg.lightIntensity,
        lightRangeM: cfg.lightRangeM,
        waterFlashIntensity: 0.9,
        flickerPhase: i * 1.73,
      });
    }

    // 3. Pooled ballistic shell streaks.
    for (let i = 0; i < cfg.maxTracers; i++) {
      const mesh = crossedQuads(`artilleryTracer_${i}`, scene, cfg.tracerWidthM, cfg.tracerLengthM);
      mesh.material = tracerMat;
      mesh.isPickable = false;
      mesh.renderingGroupId = 1;
      mesh.rotationQuaternion = null;
      mesh.setEnabled(false);
      this.#tracers.push({ mesh, shellId: -1 });
    }

    // The player's shells: alpha-blended, since an additive streak vanishes against a bright sky.
    const own = cfg.ownShell;
    const dotData = buildShellDotTexture(32);
    const dotTex = this.#texture('artilleryShellDot', dotData, 32, 32);
    const dotMat = this.#additive('artilleryShellDotMat', dotTex, new Color3(...own.dayColor));
    dotMat.diffuseTexture = null;
    dotMat.alphaMode = Constants.ALPHA_COMBINE;
    this.#ownShellMat = dotMat;
    const flakMat = this.#additive(
      'artilleryFlakTracerMat',
      dotTex,
      new Color3(...cfg.flakTracer.dayColor),
    );
    flakMat.diffuseTexture = null;
    flakMat.alphaMode = Constants.ALPHA_COMBINE;
    this.#flakTracerMat = flakMat;
    this.#ownShellAlpha = own.dayAlpha;
    for (let i = 0; i < own.pool; i++) {
      const mesh = CreatePlane(`artilleryOwnShell_${i}`, { size: 1 }, scene);
      mesh.material = dotMat;
      mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
      mesh.isPickable = false;
      mesh.renderingGroupId = 1;
      mesh.setEnabled(false);
      this.#ownShells.push({ mesh, shellId: -1, seen: false, wakeX: 0, wakeY: 0, wakeZ: 0 });
    }

    // 4. Prewarmed pooled dynamic flash PointLights (intensity 0 when idle -> zero shader recompiles).
    for (let i = 0; i < cfg.maxLights; i++) {
      const light = new PointLight(`artilleryFlashLight_${i}`, Vector3.Zero(), scene);
      light.falloffType = Light.FALLOFF_STANDARD;
      light.range = cfg.lightRangeM;
      light.diffuse = new Color3(1.0, 0.82, 0.48);
      light.specular = new Color3(1.0, 0.88, 0.62);
      light.intensity = 0;
      this.#lights.push(light);
    }
    this.#ocean?.bindArtilleryFlashLights(this.#oceanFlashes);

    // 5. World-space volumetric cordite combustion smoke (2x2 cauliflower atlas + drag/wind update).
    this.#smoke = this.#system('artillerySmoke', cfg.smokeCapacity, smokeTex, true);
    this.#smoke.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    this.#smoke.minLifeTime = cfg.smokeLifeS[0];
    this.#smoke.maxLifeTime = cfg.smokeLifeS[1];
    // Rapid initial billowing expansion followed by gentle atmospheric dispersion.
    this.#smoke.addSizeGradient(0, cfg.smokeSizeM[0], cfg.smokeSizeM[0] * 1.35);
    this.#smoke.addSizeGradient(0.14, cfg.smokeSizeM[0] * 3.1, cfg.smokeSizeM[0] * 3.8);
    this.#smoke.addSizeGradient(0.5, cfg.smokeSizeM[1] * 0.72, cfg.smokeSizeM[1] * 0.86);
    this.#smoke.addSizeGradient(1, cfg.smokeSizeM[1], cfg.smokeSizeM[1] * 1.24);
    this.#addColor(this.#smoke, this.#smokeTint, [0, 0.08, 0.36, 1], [0.18, 0.56, 0.36, 0]);
    this.#smoke.startPositionFunction = this.#spawnSmoke;
    this.#smoke.updateFunction = this.#updateSmokeParticles;

    // 6. World-space hot combustion gas transition (bridges luminous flash into grey smoke).
    this.#hotGas = this.#system('artilleryHotGas', cfg.hotGasCapacity, hotGasTex, true);
    this.#hotGas.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    this.#hotGas.minLifeTime = 0.16;
    this.#hotGas.maxLifeTime = 0.38;
    this.#hotGas.addSizeGradient(0, 1.0, 1.45);
    this.#hotGas.addSizeGradient(0.45, 2.8, 3.6);
    this.#hotGas.addSizeGradient(1, 4.4, 5.4);
    this.#hotGasTint[0]!.set(1.0, 0.66, 0.28, 0.62);
    this.#hotGasTint[1]!.set(0.68, 0.52, 0.38, 0.36);
    this.#hotGasTint[2]!.set(0.55, 0.54, 0.52, 0);
    this.#addColor(this.#hotGas, this.#hotGasTint, [0, 0.35, 1], [0.62, 0.36, 0]);
    this.#hotGas.startPositionFunction = this.#spawnHotGas;
    this.#hotGas.updateFunction = this.#updateHotGasParticles;

    // 7. World-space short-lived incandescent sparks & burning propellant grains.
    this.#sparks = this.#system('artillerySparks', cfg.sparkCapacity, sparkTex, false);
    this.#sparks.blendMode = ParticleSystem.BLENDMODE_ADD;
    this.#sparks.billboardMode = ParticleSystem.BILLBOARDMODE_STRETCHED;
    this.#sparks.minLifeTime = 0.12;
    this.#sparks.maxLifeTime = 0.42;
    this.#sparks.minSize = 0.14;
    this.#sparks.maxSize = 0.32;
    this.#sparks.minScaleX = 0.35;
    this.#sparks.maxScaleX = 0.55;
    this.#sparks.minScaleY = 1.6;
    this.#sparks.maxScaleY = 3.2;
    this.#sparks.gravity.set(0, -9.81, 0);
    this.#sparkTint[0]!.set(1.0, 0.9, 0.58, 0.92);
    this.#sparkTint[1]!.set(1.0, 0.56, 0.16, 0.72);
    this.#sparkTint[2]!.set(0.85, 0.25, 0.05, 0);
    this.#addColor(this.#sparks, this.#sparkTint, [0, 0.45, 1], [0.92, 0.72, 0]);
    this.#sparks.startPositionFunction = this.#spawnSparks;

    // 8. Thin air-disturbance wake behind the player's shells.
    this.#wakePoints = new Float32Array(own.pool * own.wakeMaxPerFrame * 3);
    this.#wake = this.#system('artilleryShellWake', own.wakeCapacity, smokeTex, true);
    this.#wake.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    this.#wake.minLifeTime = own.wakeLifeS[0];
    this.#wake.maxLifeTime = own.wakeLifeS[1];
    this.#wake.colorDead.set(0.8, 0.82, 0.84, 0);
    this.#wake.startPositionFunction = this.#spawnWake;

    for (let i = 0; i < MAX_SOURCES; i++) {
      this.#smokeSources.push(createSource());
      this.#hotGasSources.push(createSource());
      this.#sparkSources.push(createSource());
    }
    for (let i = 0; i < cfg.maxSounds; i++) {
      this.#soundKinds.push('gunFire');
      this.#soundData.push(0, 0, 0, 0);
      this.#soundShipClass.push(undefined);
      this.#soundCaliberMm.push(undefined);
    }
    this.setQuality(profile);
    this.applyLighting(lighting);
  }

  /** Active muzzle flashes and shell streaks (diagnostics, tests). */
  get activeFlashes(): number {
    let n = 0;
    for (const f of this.#flashes) if (f.active) n++;
    return n;
  }

  get activeTracers(): number {
    let n = 0;
    for (const t of this.#tracers) if (t.shellId >= 0) n++;
    return n;
  }

  /** Active dynamic flash lights currently casting non-zero light (diagnostics, tests). */
  get activeLights(): number {
    let n = 0;
    for (const l of this.#lights) if (l.intensity > 0.01) n++;
    return n;
  }

  /** Total active particles across smoke, hot combustion gas and sparks (diagnostics, tests). */
  get activeParticles(): number {
    return (
      this.#smoke.particles.length +
      this.#hotGas.particles.length +
      this.#sparks.particles.length +
      this.#wake.particles.length
    );
  }

  /**
   * Who is watching: the optic's magnification (1 = naked eye) keeps shells trackable, and the
   * gunner's own view thins the smoke in front of the lens.
   */
  setObserver(magnification: number, gunnerView: boolean): void {
    this.#opticMagnification = Math.max(1, magnification);
    this.#gunnerView = gunnerView;
  }

  setQuality(profile: QualityProfile): void {
    this.#quality = clamp(profile.navalFxScale, 0.25, 1.5);
    this.#maxActiveLights = Math.min(
      this.#lights.length,
      ARTILLERY_SYSTEM_LIMITS.maxLightsByQuality[profile.id],
    );
  }

  applyLighting(lighting: LightingConfig): void {
    const isNight = lighting.id === 'night' || lighting.night >= 0.5;
    const isDusk = !isNight && (lighting.id === 'sunset' || lighting.id === 'overcast');
    this.#lightingMode = isNight ? 'night' : isDusk ? 'dusk' : 'day';
    this.#tracerVisibility =
      isNight || lighting.id === 'sunset'
        ? this.#cfg.tracerNightVisibility
        : this.#cfg.tracerDayVisibility;

    const own = this.#cfg.ownShell;
    const [r, g, b] = isNight ? own.nightColor : own.dayColor;
    this.#ownShellMat.emissiveColor.set(r, g, b);
    const flakTracer = this.#cfg.flakTracer;
    const [fr, fg, fb] = isNight ? flakTracer.nightColor : flakTracer.dayColor;
    this.#flakTracerMat.emissiveColor.set(fr, fg, fb);
    this.#ownShellAlpha = isNight ? own.nightAlpha : own.dayAlpha;
    const wakeShade = isNight ? 0.42 : 0.86;
    this.#wake.color1.set(wakeShade, wakeShade, wakeShade, own.wakeAlpha);
    this.#wake.color2.set(wakeShade, wakeShade, wakeShade, own.wakeAlpha * 0.7);
    this.#wake.colorDead.set(wakeShade, wakeShade, wakeShade, 0);

    // WWII cordite propellant smoke: pale whitish-grey with warm early undertone in daylight,
    // naturally muted against moonlit North Atlantic night skies.
    const k = isNight
      ? 0.34
      : lighting.id === 'sunset'
        ? 0.78
        : lighting.id === 'overcast'
          ? 0.88
          : 1;
    this.#smokeShade = k;
    const warmR = lighting.id === 'sunset' ? 1.06 : 1;
    const warmB = isNight ? 1.12 : lighting.id === 'sunset' ? 0.88 : 1;
    const stops: ReadonlyArray<readonly [number, number, number]> = [
      [0.92 * warmR, 0.84, 0.72 * warmB], // brief muzzle-illuminated pale cream-grey
      [0.84 * warmR, 0.84, 0.82 * warmB], // dense whitish-grey cordite cloud
      [0.74 * warmR, 0.76, 0.77 * warmB], // expanding mid-grey ash
      [0.68 * warmR, 0.71, 0.74 * warmB], // thin dissipating wisp
    ];
    for (let i = 0; i < this.#smokeTint.length; i++) {
      const c = stops[i]!;
      this.#smokeTint[i]!.set(
        clamp(c[0] * k, 0, 1),
        clamp(c[1] * k, 0, 1),
        clamp(c[2] * k, 0, 1),
        this.#smokeTint[i]!.a,
      );
    }
  }

  /** Camera-shake impulse queued by hull hits, close shells and close blasts (consumed once). */
  consumeShockImpulse(): number {
    const s = this.#pendingShock;
    this.#pendingShock = 0;
    return s;
  }

  /** Controlled recoil kick queued when the player's 8.8 cm deck gun fires (consumed once). */
  consumeDeckGunKick(): number {
    const k = this.#pendingDeckGunKick;
    this.#pendingDeckGunKick = 0;
    return k;
  }

  /** Hands queued gunfire cues (world positions & class/caliber metadata) to `sink`. */
  drainSounds(sink: NavalSoundSink): void {
    const d = this.#soundData;
    for (let i = 0; i < this.#soundCount; i++) {
      sink(
        this.#soundKinds[i] ?? 'gunFire',
        d[i * 4] ?? 0,
        d[i * 4 + 1] ?? 0,
        d[i * 4 + 2] ?? 0,
        d[i * 4 + 3] ?? 0,
        this.#soundShipClass[i],
        this.#soundCaliberMm[i],
      );
    }
    this.#soundCount = 0;
  }

  /**
   * Per-frame update before `scene.render`. New events (by id) spawn effects once; shells
   * are drawn at the interpolated `timeS`, so pausing freezes flashes, smoke and shells cleanly.
   */
  update(
    events: readonly ArtilleryEvent[] | undefined,
    shells: readonly ShellState[] | undefined,
    timeS: number,
    simDtS: number,
    cameraPos: Vector3,
    muzzle: MuzzleResolver,
    ballisticShells?: readonly BallisticShellState[],
    alpha = 1,
    onShipShellHit?: ShipShellHitHandler,
    onSubmarineShellHit?: SubmarineShellHitHandler,
    onSubmarineNearMiss?: SubmarineNearMissHandler,
  ): void {
    if (this.#disposed) return;
    this.#cameraX = cameraPos.x;
    this.#cameraY = cameraPos.y;
    this.#cameraZ = cameraPos.z;
    const running = simDtS > 0;
    this.#simDtS = running ? clamp(simDtS, 0, 0.1) : 0;
    const step = running ? PARTICLE_STEP_S : 0;
    this.#smoke.updateSpeed = step;
    this.#hotGas.updateSpeed = step;
    this.#sparks.updateSpeed = step;
    this.#wake.updateSpeed = step;
    this.#smokeLen = 0;
    this.#smokeHead = 0;
    this.#hotGasLen = 0;
    this.#hotGasHead = 0;
    this.#sparkLen = 0;
    this.#sparkHead = 0;

    if (events) {
      // The first frame only records history (a restart never replays old shots).
      for (let i = 0; i < events.length; i++) {
        const ev = events[i]!;
        if (ev.id <= this.#lastEventId) continue;
        this.#lastEventId = ev.id;
        if (this.#primed) {
          this.#onEvent(
            ev,
            timeS,
            muzzle,
            onShipShellHit,
            onSubmarineShellHit,
            onSubmarineNearMiss,
          );
        }
      }
    }
    this.#primed = true;

    this.#updateFlashes(running ? simDtS : 0);
    this.#updateTracers(shells, ballisticShells, timeS, alpha);
    this.#updateOwnShells(ballisticShells, alpha, running);

    this.#smoke.manualEmitCount = countOf(this.#smokeSources, this.#smokeLen);
    this.#hotGas.manualEmitCount = countOf(this.#hotGasSources, this.#hotGasLen);
    this.#sparks.manualEmitCount = countOf(this.#sparkSources, this.#sparkLen);
    this.#wake.manualEmitCount = this.#wakeLen;
  }

  /** Drops every live effect (dev reset). */
  clear(): void {
    for (const f of this.#flashes) this.#endFlash(f);
    for (const t of this.#tracers) {
      t.shellId = -1;
      t.mesh.setEnabled(false);
    }
    for (const s of this.#ownShells) {
      s.shellId = -1;
      s.mesh.setEnabled(false);
    }
    for (const l of this.#lights) l.intensity = 0;
    this.#oceanFlashes.fill(0);
    this.#wake.reset();
    this.#smoke.reset();
    this.#hotGas.reset();
    this.#sparks.reset();
    this.#soundCount = 0;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#oceanFlashes.fill(0);
    this.#smoke.dispose(false);
    this.#hotGas.dispose(false);
    this.#sparks.dispose(false);
    this.#wake.dispose(false);
    for (const s of this.#ownShells) s.mesh.dispose(false, false);
    for (const l of this.#lights) l.dispose();
    this.#lights.length = 0;
    for (const f of this.#flashes) f.node.dispose(false, false);
    for (const t of this.#tracers) t.mesh.dispose(false, false);
    for (const m of this.#materials) m.dispose(false, false);
    for (const tex of this.#textures) tex.dispose();
    this.#flashes.length = 0;
    this.#tracers.length = 0;
  }

  #onEvent(
    ev: ArtilleryEvent,
    timeS: number,
    muzzle: MuzzleResolver,
    onShipShellHit?: ShipShellHitHandler,
    onSubmarineShellHit?: SubmarineShellHitHandler,
    onSubmarineNearMiss?: SubmarineNearMissHandler,
  ): void {
    const cfg = this.#cfg;
    const isSubDeckGun = ev.shipId === SUBMARINE_TARGET_ID;

    if (ev.kind === 'reloadStart') {
      this.#cue('deckGunReloadOpen', ev.positionM.x, ev.heightM, ev.positionM.z, 1);
      return;
    }
    if (ev.kind === 'reloadComplete') {
      this.#cue('deckGunReloadLock', ev.positionM.x, ev.heightM, ev.positionM.z, 1);
      return;
    }
    if (ev.kind === 'deployStart') {
      this.#cue('deckGunDeploy', ev.positionM.x, ev.heightM, ev.positionM.z, 0.85);
      return;
    }
    if (ev.kind === 'fireBlocked') {
      this.#cue('deckGunDryClick', ev.positionM.x, ev.heightM, ev.positionM.z, 0.7);
      return;
    }

    if (ev.kind === 'fire') {
      const pos = this.#muzzlePos;
      const dir = this.#muzzleDir;
      const vel = this.#muzzleVel;
      vel.setAll(0);
      if (!muzzle(ev.shipId, ev.mountId, pos, dir, ev.barrelIndex, vel)) {
        const b = ((ev.bearingDeg ?? 0) * Math.PI) / 180;
        const e = ((ev.elevationDeg ?? 7) * Math.PI) / 180;
        pos.set(ev.positionM.x, ev.heightM, ev.positionM.z);
        dir.set(Math.sin(b) * Math.cos(e), Math.sin(e), Math.cos(b) * Math.cos(e)).normalize();
      }

      const profile = resolveArtilleryClassProfile(
        isSubDeckGun ? 'uboatDeckGun' : ev.shipClass,
        ev.caliberMm,
      );
      const dist = Math.hypot(pos.x - this.#cameraX, pos.y - this.#cameraY, pos.z - this.#cameraZ);
      const lod = computeArtilleryLodScale(dist, this.#quality);

      // 1. Multi-layer irregular muzzle flash + dynamic light + ocean reflection.
      this.#spawnFlash(pos, dir, profile);

      // 2. Hot combustion gas bridging flash collapse into smoke.
      const gasCount = Math.round(profile.flash.hotGasCount * profile.particleScale * lod);
      if (gasCount > 0) {
        this.#pushSource(
          this.#hotGasSources,
          this.#hotGasLen,
          pos,
          dir,
          vel,
          gasCount,
          profile.smoke.scale,
          5.5,
          13.5,
          0.16,
          0.36,
          profile.smoke.shipVelocityInherit,
          0.6,
        );
        if (this.#hotGasLen < MAX_SOURCES) this.#hotGasLen++;
      }

      // 3. Short-lived incandescent sparks (culled gracefully at long range / low LOD).
      if (dist < ARTILLERY_SYSTEM_LIMITS.fxLodFarM) {
        const sparkCount = Math.round(profile.flash.sparkCount * profile.particleScale * lod);
        if (sparkCount > 0) {
          this.#pushSource(
            this.#sparkSources,
            this.#sparkLen,
            pos,
            dir,
            vel,
            sparkCount,
            profile.particleScale,
            profile.flash.sparkSpeedMps[0],
            profile.flash.sparkSpeedMps[1],
            0.13,
            0.4,
            profile.smoke.shipVelocityInherit * 0.5,
            1,
          );
          if (this.#sparkLen < MAX_SOURCES) this.#sparkLen++;
        }
      }

      // 4. World-space volumetric cordite combustion smoke (throttled under dense salvos).
      const fillRatio = this.#smoke.particles.length / Math.max(1, this.#cfg.smokeCapacity);
      const throttle =
        fillRatio > ARTILLERY_SYSTEM_LIMITS.smokeThrottleStartRatio
          ? clamp(
              1 -
                ((fillRatio - ARTILLERY_SYSTEM_LIMITS.smokeThrottleStartRatio) /
                  (1 - ARTILLERY_SYSTEM_LIMITS.smokeThrottleStartRatio)) *
                  0.68,
              0.3,
              1,
            )
          : 1;
      const smokeCount = Math.max(
        3,
        Math.round(profile.smoke.count * profile.particleScale * lod * throttle),
      );
      this.#pushSource(
        this.#smokeSources,
        this.#smokeLen,
        pos,
        dir,
        vel,
        smokeCount,
        profile.smoke.scale,
        profile.smoke.ejectionSpeedMps[0],
        profile.smoke.ejectionSpeedMps[1],
        profile.smoke.lifeS[0],
        profile.smoke.lifeS[1],
        profile.smoke.shipVelocityInherit,
        profile.smoke.opacity,
      );
      if (this.#smokeLen < MAX_SOURCES) this.#smokeLen++;

      // 5. Multi-layer spatial gunfire sound cue with class & caliber metadata.
      this.#cue(
        isSubDeckGun ? 'deckGunFire' : 'gunFire',
        pos.x,
        pos.y,
        pos.z,
        ev.mountId === 'flak' ? 0.6 : 1,
        ev.shipClass,
        ev.caliberMm,
      );

      if (isSubDeckGun) {
        this.#pendingDeckGunKick += ev.mountId === 'flak' ? 0.2 : 1;
        const falloff = 1 / (1 + Math.pow(dist / 28, 1.5));
        this.#pendingShock += (ev.mountId === 'flak' ? 0.025 : 0.34) * falloff;
      } else if (dist < 130) {
        // Subtle acoustic muzzle-blast pressure thump only when a destroyer fires very close.
        const prox = 1 - dist / 130;
        this.#pendingShock += 0.14 * prox * prox;
      }
      return;
    }

    const x = ev.positionM.x;
    const z = ev.positionM.z;
    const seaY = sampleWaveHeight(x, z, timeS, this.#waves);
    const dist = Math.hypot(x - this.#cameraX, seaY - this.#cameraY, z - this.#cameraZ);
    const falloff = 1 / (1 + Math.pow(dist / cfg.shockFalloffM, 1.5));
    const caliberScale =
      ev.caliberMm === cfg.flakTracer.caliberMm
        ? cfg.flakTracer.splashScale
        : clamp((ev.caliberMm ?? 120) / 120, 0.55, 1.3);

    if (ev.kind === 'submarineHit' || ev.kind === 'shipHit') {
      // Ballistic hits already carry world Y in `ev.heightM`; arcade hits carry offset above sea.
      const y = ev.caliberMm !== undefined ? ev.heightM : seaY + ev.heightM;
      const isSub = ev.kind === 'submarineHit';
      const zone = isSub ? ev.subHitZone : ev.damageZone;
      const isWaterline = zone === 'waterline';
      const classified = classifyShellImpact({
        ...(ev.damage !== undefined ? { damage: ev.damage } : {}),
        ...(ev.caliberMm !== undefined ? { caliberMm: ev.caliberMm } : {}),
        ...(zone !== undefined ? { zone } : {}),
        ...(ev.fireIgnited !== undefined ? { fireIgnited: ev.fireIgnited } : {}),
        ...(ev.floodingAdded !== undefined ? { floodingAdded: ev.floodingAdded } : {}),
      });
      const profileId: ImpactProfileId =
        isSub && ev.subSurfaceKind === 'external' ? 'shell-deck' : classified.profileId;
      const severity =
        isSub && ev.subSurfaceKind === 'external'
          ? Math.max(0.55, classified.severity * 0.8)
          : classified.severity;
      const sideBias =
        ev.localX !== undefined && Math.abs(ev.localX) > 0.3 ? Math.sign(ev.localX) : 0;
      const isDeck =
        zone === 'deck' || (isSub && (ev.localY ?? 1) >= 1.5 && zone !== 'conningTower');
      const nx = ev.normalX ?? (isDeck ? 0 : sideBias * 0.72);
      const ny = ev.normalY ?? (isDeck ? 1 : 0.68);
      const nz = ev.normalZ ?? 0;
      this.#naval.spawnSurfaceImpact(
        {
          profileId,
          x,
          y,
          z,
          nx,
          ny,
          nz,
          severity,
          waterline: isWaterline,
          seed: ev.shellId * 71 + ev.id,
        },
        false,
      );
      if (ev.kind === 'shipHit') {
        onShipShellHit?.(ev);
      } else {
        onSubmarineShellHit?.(ev, profileId, severity);
      }
      const soundKind: ArtillerySoundKind =
        profileId === 'shell-deck'
          ? 'shellHitSuperstructure'
          : profileId === 'shell-hull-light'
            ? 'impactHullLight'
            : 'shellHit';
      this.#cue(soundKind, x, y, z, severity);
      this.#pendingShock += cfg.hitShock * (isSub ? 1.05 : 0.85) * severity * falloff;
      return;
    }

    // Water impact: 3D volumetric sculpted water column locked to dynamic ocean waves + ripples.
    const [minCol, maxCol] = cfg.columnScaleRange;
    const h = (((ev.shellId * 2654435761) >>> 0) & 0xffff) / 0xffff;
    const varScale = minCol + h * (maxCol - minCol);
    const isNearMiss = Boolean(ev.nearMiss);
    const nmIntensity = clamp(ev.nearMissIntensity ?? 0.6, 0.25, 1.2);
    this.#naval.spawnWaterColumn(
      {
        profileId: isNearMiss ? 'near-miss-water' : 'shell-water',
        x,
        z,
        scale:
          caliberScale *
          varScale *
          (isNearMiss ? 1.08 : 1) *
          (isSubDeckGun ? cfg.ownShell.columnScale : 1),
        seed: ev.shellId * 131 + ev.id,
        fallout: isSubDeckGun,
      },
      false,
    );
    if (isNearMiss) {
      onSubmarineNearMiss?.(ev, nmIntensity);
    }
    this.#cue(
      'shellSplash',
      x,
      seaY,
      z,
      caliberScale * (0.85 + 0.25 * varScale) * (isNearMiss ? 1.2 : 1),
    );
    this.#pendingShock +=
      cfg.nearShock *
      caliberScale *
      varScale *
      (isNearMiss ? 1.45 + nmIntensity * 0.6 : 1) *
      falloff;
  }

  #spawnFlash(pos: Vector3, dir: Vector3, profile: ArtilleryClassProfile): void {
    let slot: FlashSlot | undefined;
    for (const f of this.#flashes) {
      if (!f.active) {
        slot = f;
        break;
      }
      if (!slot || f.ageS > slot.ageS) slot = f;
    }
    if (!slot) return;

    const r1 = this.#nextRand();
    const r2 = this.#nextRand();
    const jitter = 0.88 + 0.24 * r1;
    const flash = profile.flash;
    const light = profile.light;

    slot.active = true;
    slot.fresh = true;
    slot.ageS = 0;
    slot.durationS = flash.durationS * (0.92 + 0.16 * r2);
    slot.lengthScale = (flash.lengthM / this.#cfg.flashLengthM) * jitter;
    slot.widthScale = (flash.widthM / this.#cfg.flashWidthM) * (0.9 + 0.2 * r2);
    slot.coreScale = (flash.coreSizeM / this.#cfg.flashCoreM) * (0.92 + 0.16 * r1);
    slot.collarScale = (flash.collarSizeM / this.#cfg.flashCollarM) * (0.9 + 0.22 * r2);
    slot.intensity = flash.intensity;
    slot.lightIntensity =
      this.#lightingMode === 'night'
        ? light.intensityNight
        : this.#lightingMode === 'dusk'
          ? light.intensityDusk
          : light.intensityDay;
    slot.lightRangeM = light.rangeM;
    slot.waterFlashIntensity =
      light.waterFlashIntensity *
      (this.#lightingMode === 'night' ? 1.0 : this.#lightingMode === 'dusk' ? 0.65 : 0.28);
    slot.flickerPhase = r1 * Math.PI * 2;

    slot.node.position.copyFrom(pos);
    // Align local +Z with exact barrel bore axis, plus random roll so no two flashes look cloned.
    const horiz = Math.hypot(dir.x, dir.z);
    slot.node.rotation.set(-Math.atan2(dir.y, horiz), Math.atan2(dir.x, dir.z), r2 * Math.PI * 2);
    slot.plume.rotation.z = r1 * Math.PI * 2;
    slot.core.rotation.z = (r1 + r2) * Math.PI;
    slot.collar.rotation.z = r2 * Math.PI * 2;

    // Place local light slightly forward & above the muzzle so it illuminates the turret shield,
    // deck, nearby superstructure, metallic fittings and surrounding sea without self-clipping.
    slot.lightPos.set(pos.x + dir.x * 1.9, pos.y + dir.y * 1.9 + 0.55, pos.z + dir.z * 1.9);

    slot.plume.setEnabled(true);
    slot.core.setEnabled(true);
    slot.collar.setEnabled(true);
  }

  #endFlash(f: FlashSlot): void {
    f.active = false;
    f.plume.setEnabled(false);
    f.core.setEnabled(false);
    f.collar.setEnabled(false);
  }

  #updateFlashes(dtS: number): void {
    const topIdx = this.#topIndices;
    const topScore = this.#topScores;
    topIdx[0] = -1;
    topIdx[1] = -1;
    topScore[0] = 0;
    topScore[1] = 0;

    for (let i = 0; i < this.#flashes.length; i++) {
      const f = this.#flashes[i]!;
      if (!f.active) continue;
      if (f.fresh) {
        f.fresh = false;
        f.ageS = f.durationS * 0.12;
      } else f.ageS += dtS;
      const lightEnv = muzzleLightEnvelope(f.ageS, f.durationS);
      if (lightEnv <= 0) {
        this.#endFlash(f);
        continue;
      }

      const plumeEnv = muzzlePlumeEnvelope(f.ageS, f.durationS);
      const coreEnv = muzzleCoreEnvelope(f.ageS, f.durationS);
      const collarEnv = muzzleCollarEnvelope(f.ageS, f.durationS);
      const flicker = 0.9 + 0.1 * Math.sin(f.ageS * 145 + f.flickerPhase);

      // Explosive initial elongation followed by rapid inward collapse.
      const progress = clamp(f.ageS / Math.max(0.01, f.durationS), 0, 1);
      const grow = 0.58 + 0.58 * Math.sin(clamp(progress * 2.1, 0, 1) * Math.PI * 0.5);
      const retract = 1 - 0.38 * progress * progress;

      f.plume.setEnabled(plumeEnv > 0.005);
      if (plumeEnv > 0.005) {
        f.plume.scaling.set(
          f.widthScale * grow * (0.94 + 0.12 * flicker),
          f.widthScale * grow * (0.94 + 0.12 * flicker),
          f.lengthScale * grow * retract,
        );
        f.plume.visibility = clamp(plumeEnv * f.intensity * flicker, 0, 1);
      }

      f.core.setEnabled(coreEnv > 0.005);
      if (coreEnv > 0.005) {
        const cs = f.coreScale * (0.75 + 0.45 * (1 - coreEnv));
        f.core.scaling.set(cs, cs, cs * (0.95 + 0.35 * coreEnv));
        f.core.visibility = clamp(coreEnv * f.intensity, 0, 1);
      }

      f.collar.setEnabled(collarEnv > 0.005);
      if (collarEnv > 0.005) {
        const colS = f.collarScale * (0.68 + 0.52 * (1 - collarEnv));
        f.collar.scaling.set(colS, colS, colS);
        f.collar.visibility = clamp(collarEnv * f.intensity * 0.88, 0, 1);
      }

      // Rank active flashes for dynamic PointLight & Ocean reflection budgets (closest/brightest win).
      const dist = Math.hypot(
        f.lightPos.x - this.#cameraX,
        f.lightPos.y - this.#cameraY,
        f.lightPos.z - this.#cameraZ,
      );
      const score = (lightEnv * f.lightIntensity) / (1 + dist / 260);
      if (score > topScore[0]!) {
        topScore[1] = topScore[0]!;
        topIdx[1] = topIdx[0]!;
        topScore[0] = score;
        topIdx[0] = i;
      } else if (score > topScore[1]!) {
        topScore[1] = score;
        topIdx[1] = i;
      }
    }

    // Drive pooled PointLights (respecting quality budget) and Ocean water-flash reflections.
    this.#oceanFlashes.fill(0);
    for (let li = 0; li < this.#lights.length; li++) {
      const light = this.#lights[li]!;
      const flashIndex = topIdx[li] ?? -1;
      const f = flashIndex >= 0 ? this.#flashes[flashIndex] : undefined;
      if (!f) {
        light.intensity = 0;
        continue;
      }
      const env = muzzleLightEnvelope(f.ageS, f.durationS);
      const hot = clamp((env - 0.25) / 0.75, 0, 1);
      if (li < this.#maxActiveLights) {
        light.position.copyFrom(f.lightPos);
        light.range = f.lightRangeM * (0.88 + 0.16 * hot);
        // Shift from blazing golden-white at detonation to warm amber-orange as gases cool.
        light.diffuse.set(1.0, 0.52 + 0.4 * hot, 0.15 + 0.48 * hot);
        light.specular.set(1.0, 0.64 + 0.3 * hot, 0.26 + 0.48 * hot);
        light.intensity = f.lightIntensity * env;
      } else {
        light.intensity = 0;
      }

      if (li < 2) {
        const o = li * 4;
        this.#oceanFlashes[o] = f.lightPos.x;
        this.#oceanFlashes[o + 1] = f.lightPos.y;
        this.#oceanFlashes[o + 2] = f.lightPos.z;
        this.#oceanFlashes[o + 3] = env * f.waterFlashIntensity;
      }
    }
  }

  #updateTracers(
    shells: readonly ShellState[] | undefined,
    ballisticShells: readonly BallisticShellState[] | undefined,
    timeS: number,
    alpha: number,
  ): void {
    const list = shells ?? [];
    const ballistic = ballisticShells ?? [];
    for (const t of this.#tracers) {
      if (t.shellId < 0) continue;
      let alive = false;
      for (let i = 0; i < list.length; i++) {
        if (list[i]!.id === t.shellId) {
          alive = true;
          break;
        }
      }
      if (!alive) {
        for (let i = 0; i < ballistic.length; i++) {
          if (ballistic[i]!.id === t.shellId) {
            alive = true;
            break;
          }
        }
      }
      if (!alive) {
        t.shellId = -1;
        t.mesh.setEnabled(false);
      }
    }

    const claimTracer = (shellId: number): Tracer | undefined => {
      let free: Tracer | undefined;
      for (const t of this.#tracers) {
        if (t.shellId === shellId) return t;
        if (!free && t.shellId < 0) free = t;
      }
      if (free) free.shellId = shellId;
      return free;
    };

    for (let i = 0; i < list.length; i++) {
      const shell = list[i]!;
      const tracer = claimTracer(shell.id);
      if (!tracer) continue;
      const p = this.#shellPos;
      const q = this.#shellPrev;
      const u = shellPositionAt(shell, timeS, p);
      shellPositionAt(shell, timeS - 0.05, q);
      const dx = p.x - q.x;
      const dy = p.y - q.y;
      const dz = p.z - q.z;
      const len = Math.hypot(dx, dy, dz);
      const visible = u > 0.04 && u < 0.995 && len > 1e-4;
      tracer.mesh.setEnabled(visible);
      if (!visible) continue;
      const m = tracer.mesh;
      m.scaling.setAll(1);
      m.position.set(
        p.x - (dx / len) * this.#cfg.tracerLengthM * 0.5,
        p.y - (dy / len) * this.#cfg.tracerLengthM * 0.5,
        p.z - (dz / len) * this.#cfg.tracerLengthM * 0.5,
      );
      m.rotation.set(-Math.atan2(dy, Math.hypot(dx, dz)), Math.atan2(dx, dz), 0);
      m.visibility = this.#tracerVisibility;
    }

    for (let i = 0; i < ballistic.length; i++) {
      const shell = ballistic[i]!;
      const tracer = claimTracer(shell.id);
      if (!tracer) continue;
      const p = this.#shellPos;
      interpolateBallisticShell(shell, alpha, p);
      const vx = shell.velocityMps.x;
      const vy = shell.velocityMps.y;
      const vz = shell.velocityMps.z;
      const spd = Math.hypot(vx, vy, vz);
      const visible = shell.ageS > 0.025 && spd > 1;
      tracer.mesh.setEnabled(visible);
      if (!visible) continue;
      const m = tracer.mesh;
      const inv = 1 / spd;
      const light = shell.caliberMm === this.#cfg.flakTracer.caliberMm;
      const width = light ? this.#cfg.flakTracer.streakWidth : 1;
      const length = light ? this.#cfg.flakTracer.streakLength : 1;
      m.scaling.set(width, width, length);
      const halfLen = this.#cfg.tracerLengthM * 0.45 * length;
      m.position.set(p.x - vx * inv * halfLen, p.y - vy * inv * halfLen, p.z - vz * inv * halfLen);
      m.rotation.set(-Math.atan2(vy, Math.hypot(vx, vz)), Math.atan2(vx, vz), 0);
      m.visibility = Math.min(1, this.#tracerVisibility * 1.35);
    }
  }

  /** Draws the player's shells at a size that can be followed and lays their wake. */
  #updateOwnShells(
    shells: readonly BallisticShellState[] | undefined,
    alpha: number,
    running: boolean,
  ): void {
    const cfg = this.#cfg.ownShell;
    const flak = this.#cfg.flakTracer;
    this.#wakeLen = 0;
    this.#wakeHead = 0;
    for (const s of this.#ownShells) s.seen = false;
    const count = shells?.length ?? 0;
    for (let i = 0; i < count; i++) {
      const shell = shells![i]!;
      if (shell.ownerId !== SUBMARINE_TARGET_ID) continue;
      let slot: OwnShell | undefined;
      for (const s of this.#ownShells) {
        if (s.shellId === shell.id) {
          slot = s;
          break;
        }
        if (!slot && s.shellId < 0) slot = s;
      }
      if (!slot) continue;
      const p = this.#shellPos;
      interpolateBallisticShell(shell, alpha, p);
      const isFlak = shell.caliberMm === flak.caliberMm;
      if (slot.shellId !== shell.id) {
        slot.shellId = shell.id;
        slot.mesh.material = isFlak ? this.#flakTracerMat : this.#ownShellMat;
        slot.wakeX = p.x;
        slot.wakeY = p.y;
        slot.wakeZ = p.z;
      }
      slot.seen = true;
      const dist = Math.hypot(p.x - this.#cameraX, p.y - this.#cameraY, p.z - this.#cameraZ);
      const size = Math.max(
        isFlak ? flak.sizeM : cfg.sizeM,
        (dist * (isFlak ? flak.minAngularSize : cfg.minAngularSize)) / this.#opticMagnification,
      );
      slot.mesh.position.set(p.x, p.y, p.z);
      slot.mesh.scaling.setAll(size);
      slot.mesh.visibility = isFlak ? flak.alpha : this.#ownShellAlpha;
      slot.mesh.setEnabled(shell.ageS > (isFlak ? 0.01 : 0.04));

      if (!running || isFlak) continue;
      const dx = p.x - slot.wakeX;
      const dy = p.y - slot.wakeY;
      const dz = p.z - slot.wakeZ;
      const gaps = Math.floor(Math.hypot(dx, dy, dz) / cfg.wakeSpacingM);
      if (gaps <= 0) continue;
      const n = Math.min(cfg.wakeMaxPerFrame, gaps);
      for (let k = 1; k <= n; k++) {
        const o = this.#wakeLen * 3;
        this.#wakePoints[o] = slot.wakeX + (dx * k) / n;
        this.#wakePoints[o + 1] = slot.wakeY + (dy * k) / n;
        this.#wakePoints[o + 2] = slot.wakeZ + (dz * k) / n;
        this.#wakeLen++;
      }
      slot.wakeX = p.x;
      slot.wakeY = p.y;
      slot.wakeZ = p.z;
      this.#wake.minSize = size * 0.8;
      this.#wake.maxSize = size * 1.3;
    }
    for (const s of this.#ownShells) {
      if (s.shellId < 0 || s.seen) continue;
      s.shellId = -1;
      s.mesh.setEnabled(false);
    }
  }

  readonly #spawnWake = (_w: Matrix, out: Vector3, p: Particle): void => {
    if (this.#wakeHead >= this.#wakeLen) return kill(p, out);
    const o = this.#wakeHead++ * 3;
    out.set(this.#wakePoints[o]!, this.#wakePoints[o + 1]!, this.#wakePoints[o + 2]!);
    p.direction.set(WIND_SMOKE_X, 0, WIND_SMOKE_Z);
  };

  #cue(
    kind: ArtillerySoundKind,
    x: number,
    y: number,
    z: number,
    intensity: number,
    shipClass?: ShipClass,
    caliberMm?: number,
  ): void {
    const i = this.#soundCount;
    if (i >= this.#cfg.maxSounds) return;
    this.#soundKinds[i] = kind;
    const d = this.#soundData;
    d[i * 4] = x;
    d[i * 4 + 1] = y;
    d[i * 4 + 2] = z;
    d[i * 4 + 3] = intensity;
    this.#soundShipClass[i] = shipClass;
    this.#soundCaliberMm[i] = caliberMm;
    this.#soundCount = i + 1;
  }

  #pushSource(
    list: BlastSource[],
    len: number,
    pos: Vector3,
    dir: Vector3,
    vel: Vector3,
    count: number,
    scale: number,
    speedMin: number,
    speedMax: number,
    lifeMin: number,
    lifeMax: number,
    shipInherit: number,
    opacity: number,
  ): void {
    const s = list[len];
    if (!s) return;
    s.x = pos.x;
    s.y = pos.y;
    s.z = pos.z;
    s.dx = dir.x;
    s.dy = dir.y;
    s.dz = dir.z;
    s.vx = vel.x;
    s.vy = vel.y;
    s.vz = vel.z;
    s.count = Math.max(1, Math.floor(count));
    s.scale = scale;
    s.speedMin = speedMin;
    s.speedMax = speedMax;
    s.lifeMin = lifeMin;
    s.lifeMax = lifeMax;
    s.shipInherit = shipInherit;
    s.opacity = opacity;
  }

  /**
   * Volumetric cordite smoke: erupts forward from the muzzle inheriting part of the moving
   * destroyer's velocity, then detaches in world space and drifts downwind while dispersing.
   */
  readonly #spawnSmoke = (_w: Matrix, out: Vector3, p: Particle): void => {
    const s = this.#takeSource(this.#smokeSources, this.#smokeLen, 0);
    if (!s) return kill(p, out);
    const rAlong = this.#nextRand();
    const along = 0.5 + rAlong * 4.4 * s.scale;
    const spread = (0.35 + rAlong * 1.1) * s.scale;
    out.set(
      s.x + s.dx * along + (this.#nextRand() - 0.5) * spread,
      s.y + s.dy * along + (this.#nextRand() - 0.5) * spread * 0.75,
      s.z + s.dz * along + (this.#nextRand() - 0.5) * spread,
    );
    const blastSpd = s.speedMin + this.#nextRand() * (s.speedMax - s.speedMin);
    const turb = 2.6 * s.scale;
    p.direction.set(
      s.dx * blastSpd + s.vx * s.shipInherit + (this.#nextRand() - 0.5) * turb,
      s.dy * blastSpd + 0.45 + this.#nextRand() * 1.35,
      s.dz * blastSpd + s.vz * s.shipInherit + (this.#nextRand() - 0.5) * turb,
    );
    p.lifeTime = s.lifeMin + this.#nextRand() * (s.lifeMax - s.lifeMin);
    p.cellIndex = Math.floor(this.#nextRand() * 4);
    const toneVar = 0.84 + 0.2 * this.#nextRand();
    const shade = this.#smokeShade * toneVar;
    p.color.set(
      clamp(0.84 * shade, 0, 1),
      clamp(0.84 * shade, 0, 1),
      clamp(0.82 * shade, 0, 1),
      s.opacity,
    );
  };

  /** Hot combustion gas cloud bridging flash collapse into billowing smoke. */
  readonly #spawnHotGas = (_w: Matrix, out: Vector3, p: Particle): void => {
    const s = this.#takeSource(this.#hotGasSources, this.#hotGasLen, 1);
    if (!s) return kill(p, out);
    const along = 0.4 + this.#nextRand() * 3.2 * s.scale;
    out.set(
      s.x + s.dx * along + (this.#nextRand() - 0.5) * 0.65,
      s.y + s.dy * along + (this.#nextRand() - 0.5) * 0.5,
      s.z + s.dz * along + (this.#nextRand() - 0.5) * 0.65,
    );
    const spd = s.speedMin + this.#nextRand() * (s.speedMax - s.speedMin);
    p.direction.set(
      s.dx * spd + s.vx * s.shipInherit + (this.#nextRand() - 0.5) * 2.4,
      s.dy * spd + (this.#nextRand() - 0.5) * 1.8,
      s.dz * spd + s.vz * s.shipInherit + (this.#nextRand() - 0.5) * 2.4,
    );
    p.lifeTime = s.lifeMin + this.#nextRand() * (s.lifeMax - s.lifeMin);
    p.cellIndex = Math.floor(this.#nextRand() * 4);
  };

  /** Short-lived burning propellant sparks & incandescent grains ejected out the bore. */
  readonly #spawnSparks = (_w: Matrix, out: Vector3, p: Particle): void => {
    const s = this.#takeSource(this.#sparkSources, this.#sparkLen, 2);
    if (!s) return kill(p, out);
    const along = 0.25 + this.#nextRand() * 2.0 * s.scale;
    out.set(
      s.x + s.dx * along + (this.#nextRand() - 0.5) * 0.35,
      s.y + s.dy * along + (this.#nextRand() - 0.5) * 0.35,
      s.z + s.dz * along + (this.#nextRand() - 0.5) * 0.35,
    );
    const spd = s.speedMin + this.#nextRand() * (s.speedMax - s.speedMin);
    const cone = 0.24 * spd;
    p.direction.set(
      s.dx * spd + s.vx * s.shipInherit + (this.#nextRand() - 0.5) * cone,
      s.dy * spd + (this.#nextRand() - 0.4) * cone,
      s.dz * spd + s.vz * s.shipInherit + (this.#nextRand() - 0.5) * cone,
    );
    p.lifeTime = s.lifeMin + this.#nextRand() * (s.lifeMax - s.lifeMin);
  };

  /**
   * Custom zero-allocation particle integrator for cordite smoke:
   * rapidly arrests muzzle blast momentum via aerodynamic drag toward ambient North Atlantic
   * sea wind + gentle thermal rise so smoke clouds detach cleanly from moving destroyers.
   */
  readonly #updateSmokeParticles = (particles: Particle[]): void => {
    const dt = this.#simDtS;
    if (dt <= 0) return;
    const drag = Math.exp(-3.0 * dt);
    const light = this.#cfg.lightSmoke;
    const sizeGradients = this.#smoke.getSizeGradients();
    const colorGradients = this.#smoke.getColorGradients();
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i]!;
      p.age += dt;
      if (p.age >= p.lifeTime) {
        this.#smoke.recycleParticle(p);
        i--;
        continue;
      }
      // Exact exponential drag toward ambient sea wind + buoyant thermal lift.
      p.direction.x = WIND_SMOKE_X + (p.direction.x - WIND_SMOKE_X) * drag;
      p.direction.y = 0.48 + (p.direction.y - 0.48) * drag;
      p.direction.z = WIND_SMOKE_Z + (p.direction.z - WIND_SMOKE_Z) * drag;

      p.position.x += p.direction.x * dt;
      p.position.y += p.direction.y * dt;
      p.position.z += p.direction.z * dt;
      p.angle += p.angularSpeed * dt;

      const ratio = clamp(p.age / Math.max(0.001, p.lifeTime), 0, 1);
      // Deterministic zero-allocation per-puff variation derived from lifetime.
      const sizeMix = (p.lifeTime * 7.913) % 1;
      const toneVar = 0.86 + 0.22 * ((p.lifeTime * 13.37) % 1);
      if (sizeGradients && sizeGradients.length > 0) {
        p.size = sampleGradientScalar(sizeGradients, ratio, sizeMix);
      }
      if (colorGradients && colorGradients.length > 0) {
        sampleGradientColor(colorGradients, ratio, p.color);
        p.color.r = clamp(p.color.r * toneVar, 0, 1);
        p.color.g = clamp(p.color.g * toneVar, 0, 1);
        p.color.b = clamp(p.color.b * toneVar, 0, 1);
      }
      const isLight = p.lifeTime < light.maxLifeS;
      if (isLight) {
        p.size *= light.scale;
        p.color.a *= light.alpha;
      }
      if (this.#gunnerView) {
        const range = isLight ? light.clearM : this.#cfg.gunnerSmokeClearM;
        const clearM = range[0];
        const fullM = range[1];
        const dist = Math.hypot(
          p.position.x - this.#cameraX,
          p.position.y - this.#cameraY,
          p.position.z - this.#cameraZ,
        );
        p.color.a *= clamp((dist - clearM) / (fullM - clearM), 0, 1);
      }
    }
  };

  /** Fast aerodynamic drag integrator for brief hot combustion gas puffs. */
  readonly #updateHotGasParticles = (particles: Particle[]): void => {
    const dt = this.#simDtS;
    if (dt <= 0) return;
    const drag = Math.exp(-5.5 * dt);
    const sizeGradients = this.#hotGas.getSizeGradients();
    const colorGradients = this.#hotGas.getColorGradients();
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i]!;
      p.age += dt;
      if (p.age >= p.lifeTime) {
        this.#hotGas.recycleParticle(p);
        i--;
        continue;
      }
      p.direction.x *= drag;
      p.direction.y = p.direction.y * drag + 0.5 * dt;
      p.direction.z *= drag;
      p.position.x += p.direction.x * dt;
      p.position.y += p.direction.y * dt;
      p.position.z += p.direction.z * dt;
      p.angle += p.angularSpeed * dt;

      const ratio = clamp(p.age / Math.max(0.001, p.lifeTime), 0, 1);
      const sizeMix = (p.lifeTime * 11.73) % 1;
      if (sizeGradients && sizeGradients.length > 0) {
        p.size = sampleGradientScalar(sizeGradients, ratio, sizeMix);
      }
      if (colorGradients && colorGradients.length > 0) {
        sampleGradientColor(colorGradients, ratio, p.color);
      }
    }
  };

  #takeSource(list: BlastSource[], len: number, kind: 0 | 1 | 2): BlastSource | null {
    let head = kind === 0 ? this.#smokeHead : kind === 1 ? this.#hotGasHead : this.#sparkHead;
    while (head < len && (list[head]?.count ?? 0) <= 0) head++;
    if (kind === 0) this.#smokeHead = head;
    else if (kind === 1) this.#hotGasHead = head;
    else this.#sparkHead = head;
    const s = head < len ? list[head] : undefined;
    if (!s) return null;
    s.count--;
    return s;
  }

  #system(
    name: string,
    capacity: number,
    texture: Texture,
    spriteAtlas2x2: boolean,
  ): ParticleSystem {
    const system = new ParticleSystem(name, capacity, this.#scene);
    system.particleTexture = texture;
    system.emitter = Vector3.Zero();
    system.isLocal = false;
    system.emitRate = 0;
    system.manualEmitCount = 0;
    system.updateSpeed = PARTICLE_STEP_S;
    system.minEmitPower = 1;
    system.maxEmitPower = 1;
    system.minAngularSpeed = -0.55;
    system.maxAngularSpeed = 0.55;
    system.minInitialRotation = 0;
    system.maxInitialRotation = Math.PI * 2;
    system.renderingGroupId = 1;
    system.applyFog = true;
    system.startDirectionFunction = keepDirection;
    if (spriteAtlas2x2) {
      system.isAnimationSheetEnabled = true;
      system.spriteCellWidth = 128;
      system.spriteCellHeight = 128;
      system.startSpriteCellID = 0;
      system.endSpriteCellID = 3;
      system.spriteRandomStartCell = true;
      system.spriteCellChangeSpeed = 0;
    }
    // Started up front so shaders compile before the first shot (prewarm).
    system.start();
    return system;
  }

  #addColor(system: ParticleSystem, tints: Color4[], stops: number[], alphas: number[]): void {
    for (let i = 0; i < stops.length; i++) {
      const tint = tints[i]!;
      tint.a = alphas[i] ?? 0;
      system.addColorGradient(stops[i] ?? 0, tint);
    }
  }

  #additive(name: string, texture: Texture, color: Color3): StandardMaterial {
    const mat = new StandardMaterial(name, this.#scene);
    mat.diffuseTexture = texture;
    mat.opacityTexture = texture;
    mat.emissiveColor = color;
    mat.diffuseColor = Color3.Black();
    mat.specularColor = Color3.Black();
    mat.disableLighting = true;
    mat.backFaceCulling = false;
    mat.alphaMode = Constants.ALPHA_ADD;
    mat.useAlphaFromDiffuseTexture = false;
    mat.fogEnabled = true;
    this.#materials.push(mat);
    return mat;
  }

  #texture(name: string, data: Uint8Array, width: number, height: number): Texture {
    const tex = RawTexture.CreateRGBATexture(
      data,
      width,
      height,
      this.#scene,
      true,
      false,
      Texture.TRILINEAR_SAMPLINGMODE,
    );
    tex.name = name;
    tex.hasAlpha = true;
    tex.wrapU = Texture.CLAMP_ADDRESSMODE;
    tex.wrapV = Texture.CLAMP_ADDRESSMODE;
    this.#textures.push(tex);
    return tex;
  }

  #nextRand(): number {
    this.#randSeed = (this.#randSeed * 16807) % 2147483647;
    return (this.#randSeed % 1000) / 1000;
  }
}

function createSource(): BlastSource {
  return {
    x: 0,
    y: 0,
    z: 0,
    dx: 0,
    dy: 1,
    dz: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    count: 0,
    scale: 1,
    speedMin: 8,
    speedMax: 16,
    lifeMin: 4,
    lifeMax: 8,
    shipInherit: 0.45,
    opacity: 0.55,
  };
}

function countOf(sources: readonly BlastSource[], len: number): number {
  let n = 0;
  for (let i = 0; i < len; i++) n += sources[i]?.count ?? 0;
  return n;
}

function keepDirection(): void {}

function kill(p: Particle, out: Vector3): void {
  p.lifeTime = 0;
  out.set(0, -10000, 0);
}

function sampleGradientScalar(
  gradients: ReadonlyArray<{ gradient: number; factor1: number; factor2?: number }>,
  ratio: number,
  mix = 0.5,
): number {
  const val = (g: { factor1: number; factor2?: number }): number =>
    g.factor2 !== undefined ? g.factor1 + (g.factor2 - g.factor1) * mix : g.factor1;
  const first = gradients[0]!;
  if (ratio <= first.gradient) return val(first);
  for (let i = 1; i < gradients.length; i++) {
    const prev = gradients[i - 1]!;
    const curr = gradients[i]!;
    if (ratio <= curr.gradient) {
      const span = Math.max(1e-4, curr.gradient - prev.gradient);
      const t = (ratio - prev.gradient) / span;
      const a = val(prev);
      const b = val(curr);
      return a + (b - a) * t;
    }
  }
  return val(gradients[gradients.length - 1]!);
}

function sampleGradientColor(
  gradients: ReadonlyArray<{ gradient: number; color1: Color4 }>,
  ratio: number,
  out: Color4,
): void {
  const first = gradients[0]!;
  if (ratio <= first.gradient) {
    out.copyFrom(first.color1);
    return;
  }
  for (let i = 1; i < gradients.length; i++) {
    const prev = gradients[i - 1]!;
    const curr = gradients[i]!;
    if (ratio <= curr.gradient) {
      const span = Math.max(1e-4, curr.gradient - prev.gradient);
      const t = (ratio - prev.gradient) / span;
      const a = prev.color1;
      const b = curr.color1;
      out.r = a.r + (b.r - a.r) * t;
      out.g = a.g + (b.g - a.g) * t;
      out.b = a.b + (b.b - a.b) * t;
      out.a = a.a + (b.a - a.a) * t;
      return;
    }
  }
  out.copyFrom(gradients[gradients.length - 1]!.color1);
}

/**
 * 3-plane star-crossed directional muzzle flame plume along local +Z, mapped to one cell
 * of the 2x2 turbulent flame atlas (`cellIndex` in 0..3). Reads volumetrically from every angle.
 */
function starPlumeMesh(
  name: string,
  scene: Scene,
  width: number,
  length: number,
  cellIndex: number,
): Mesh {
  const u0 = (cellIndex % 2) * 0.5;
  const v0 = Math.floor(cellIndex / 2) * 0.5;
  const u1 = u0 + 0.5;
  const v1 = v0 + 0.5;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const angles = [0, Math.PI / 3, (2 * Math.PI) / 3];
  const widthMods = [1.0, 0.92, 1.06];
  const lenMods = [1.0, 0.94, 0.97];

  for (let p = 0; p < angles.length; p++) {
    const ang = angles[p]!;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const hw = width * 0.5 * (widthMods[p] ?? 1);
    const z1 = length * (lenMods[p] ?? 1);
    const base = p * 4;
    positions.push(
      -hw * ca,
      -hw * sa,
      -0.15,
      hw * ca,
      hw * sa,
      -0.15,
      hw * ca,
      hw * sa,
      z1,
      -hw * ca,
      -hw * sa,
      z1,
    );
    uvs.push(u0, v0, u1, v0, u1, v1, u0, v1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const normals: number[] = [];
  VertexData.ComputeNormals(positions, indices, normals);
  const data = new VertexData();
  data.positions = positions;
  data.indices = indices;
  data.uvs = uvs;
  data.normals = normals;
  const mesh = new Mesh(name, scene);
  data.applyToMesh(mesh);
  return mesh;
}

/** Compact 3-plane asymmetric incandescent muzzle-throat core (non-spherical). */
function irregularCoreMesh(name: string, scene: Scene, size: number): Mesh {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const angles = [0.15, Math.PI / 3 + 0.15, (2 * Math.PI) / 3 + 0.15];
  const hw = size * 0.48;
  const z0 = -size * 0.18;
  const z1 = size * 1.15;

  for (let p = 0; p < angles.length; p++) {
    const ang = angles[p]!;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const base = p * 4;
    positions.push(
      -hw * ca,
      -hw * sa,
      z0,
      hw * ca,
      hw * sa,
      z0,
      hw * ca,
      hw * sa,
      z1,
      -hw * ca,
      -hw * sa,
      z1,
    );
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const normals: number[] = [];
  VertexData.ComputeNormals(positions, indices, normals);
  const data = new VertexData();
  data.positions = positions;
  data.indices = indices;
  data.uvs = uvs;
  data.normals = normals;
  const mesh = new Mesh(name, scene);
  data.applyToMesh(mesh);
  return mesh;
}

/** Dual slightly-canted perpendicular muzzle-mouth gas blast quads (visible head-on & abeam). */
function blastCollarMesh(name: string, scene: Scene, diameter: number): Mesh {
  const h = diameter * 0.5;
  // prettier-ignore
  const positions = [
    -h, -h, 0.22,  h, -h, 0.22,  h,  h, 0.22, -h,  h, 0.22,
    -h * 0.85, -h * 0.85, 0.72,  h * 0.85, -h * 0.85, 0.58,  h * 0.85,  h * 0.85, 0.72, -h * 0.85,  h * 0.85, 0.58,
  ];
  const uvs = [0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1];
  const indices = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7];
  const normals: number[] = [];
  VertexData.ComputeNormals(positions, indices, normals);
  const data = new VertexData();
  data.positions = positions;
  data.indices = indices;
  data.uvs = uvs;
  data.normals = normals;
  const mesh = new Mesh(name, scene);
  data.applyToMesh(mesh);
  return mesh;
}

/** Two perpendicular quads along local +Z (used for ballistic shell tracers). */
function crossedQuads(
  name: string,
  scene: Scene,
  width: number,
  length: number,
  centred = false,
): Mesh {
  const h = width / 2;
  const z0 = centred ? -length / 2 : 0;
  const z1 = centred ? length / 2 : length;
  // prettier-ignore
  const positions = [
    -h, 0, z0, h, 0, z0, h, 0, z1, -h, 0, z1,
    0, -h, z0, 0, h, z0, 0, h, z1, 0, -h, z1,
  ];
  const uvs = [0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1];
  const indices = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7];
  const normals: number[] = [];
  VertexData.ComputeNormals(positions, indices, normals);
  const data = new VertexData();
  data.positions = positions;
  data.indices = indices;
  data.uvs = uvs;
  data.normals = normals;
  const mesh = new Mesh(name, scene);
  data.applyToMesh(mesh);
  return mesh;
}

/**
 * 2x2 irregular turbulent naval muzzle flame plume atlas (256x256 RGBA8).
 * Each cell encodes a distinct billowing asymmetric WWII naval cannon fire plume:
 * blazing white-yellow base expanding rapidly into jagged scalloped yellow-orange flame tongues
 * (never a smooth cone or static sphere).
 */
function buildMuzzlePlumeAtlas(
  cellSize: number,
  seed: number,
): { readonly data: Uint8Array; readonly width: number; readonly height: number } {
  const size = cellSize * 2;
  const data = new Uint8Array(size * size * 4);
  for (let cell = 0; cell < 4; cell++) {
    const nField = generateTileableHeightField(cellSize, seed + cell * 113, 4, 5);
    const fineField = generateTileableHeightField(cellSize, seed + cell * 211 + 37, 3, 10);
    const ox = (cell % 2) * cellSize;
    const oy = Math.floor(cell / 2) * cellSize;

    for (let y = 0; y < cellSize; y++) {
      const v = (y + 0.5) / cellSize; // 0 at muzzle mouth, 1 at plume tip
      for (let x = 0; x < cellSize; x++) {
        const u = ((x + 0.5) / cellSize) * 2 - 1; // -1..1 across plume
        const n = nField[y * cellSize + x] ?? 0.5;
        const f = fineField[y * cellSize + x] ?? 0.5;

        // Billowing naval blast profile: narrow at barrel mouth, bulging violently mid-plume,
        // breaking into jagged flame fingers toward the tip.
        const sway = Math.sin(v * 6.5 + cell * 1.9 + n * 2.4) * (0.06 + 0.12 * v);
        const uu = u + sway;
        const bulge = Math.sin(Math.pow(v, 0.58) * Math.PI);
        const scalloped = 0.72 + 0.58 * n + 0.24 * (f - 0.5);
        const tongue = 0.5 + 0.5 * Math.sin(uu * 9.5 + cell * 2.3 + v * 5.2 + n * 4.0);
        const halfW = clamp((0.18 + 0.72 * bulge) * scalloped * (0.82 + 0.28 * tongue), 0.04, 0.94);

        const across = Math.abs(uu) / halfW;
        const body = clamp(1 - across, 0, 1);
        const axial = clamp(v / 0.08, 0, 1) * clamp((1.0 - v + (n - 0.42) * 0.44) / 0.36, 0, 1);
        const border =
          clamp((0.96 - Math.abs(u)) / 0.14, 0, 1) *
          clamp((0.97 - v) / 0.12, 0, 1) *
          clamp(v / 0.04, 0, 1);

        const alpha = Math.pow(body, 1.35) * Math.pow(axial, 1.1) * (0.55 + 0.45 * f) * border;
        // Hot incandescent white-yellow core near base & centerline -> rich yellow-orange edges.
        const heat = clamp((1 - v * 0.82) * (1 - across * 0.65) + (n - 0.5) * 0.28, 0, 1);
        const r = 255;
        const g = Math.round(clamp(0.42 + 0.58 * Math.pow(heat, 0.78), 0, 1) * 255);
        const b = Math.round(clamp(0.08 + 0.78 * Math.pow(heat, 1.65), 0, 1) * 255);

        const o = ((oy + y) * size + ox + x) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = Math.round(clamp(alpha, 0, 1) * 255);
      }
    }
  }
  return { data, width: size, height: size };
}

/** Irregular incandescent white-yellow muzzle throat flash (non-spherical multi-lobe). */
function buildMuzzleCoreTexture(
  size: number,
  seed: number,
): { readonly data: Uint8Array; readonly width: number; readonly height: number } {
  const noise = generateTileableHeightField(size, seed, 4, 6);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size; // 0 = muzzle, 1 = forward
    for (let x = 0; x < size; x++) {
      const u = ((x + 0.5) / size) * 2 - 1;
      const n = noise[y * size + x] ?? 0.5;
      const dx = u * 1.15;
      const dy = (v - 0.34) * 1.55;
      const ang = Math.atan2(dy, dx);
      const spikes = 0.74 + 0.22 * Math.sin(ang * 5 + 0.7) + 0.16 * Math.cos(ang * 8 - 1.1);
      const r = Math.hypot(dx, dy) / Math.max(0.25, spikes + (n - 0.5) * 0.45);
      const border = clamp((0.95 - Math.abs(u)) / 0.16, 0, 1) * clamp((0.96 - v) / 0.16, 0, 1);
      const hot = clamp(1 - r, 0, 1);
      const alpha = Math.pow(hot, 1.65) * (0.65 + 0.35 * n) * border;
      const o = (y * size + x) * 4;
      data[o] = 255;
      data[o + 1] = Math.round(clamp(0.78 + 0.22 * hot, 0, 1) * 255);
      data[o + 2] = Math.round(clamp(0.36 + 0.56 * hot * hot, 0, 1) * 255);
      data[o + 3] = Math.round(clamp(alpha, 0, 1) * 255);
    }
  }
  return { data, width: size, height: size };
}

/** Ragged radial muzzle blast shock collar (visible from head-on & oblique perspectives). */
function buildMuzzleCollarTexture(
  size: number,
  seed: number,
): { readonly data: Uint8Array; readonly width: number; readonly height: number } {
  const noise = generateTileableHeightField(size, seed, 4, 7);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const v = ((y + 0.5) / size) * 2 - 1;
    for (let x = 0; x < size; x++) {
      const u = ((x + 0.5) / size) * 2 - 1;
      const n = noise[y * size + x] ?? 0.5;
      const ang = Math.atan2(v, u);
      const petals =
        0.58 +
        0.18 * Math.sin(ang * 5 + n * 2.5) +
        0.14 * Math.cos(ang * 7 - 1.3) +
        0.1 * Math.sin(ang * 11 + 0.5);
      const r = Math.hypot(u, v);
      const outer = clamp((petals + (n - 0.5) * 0.42 - r) / 0.34, 0, 1);
      const coreBoost = Math.exp(-r * r * 6.5) * 0.72;
      const border =
        clamp((0.96 - Math.abs(u)) / 0.16, 0, 1) * clamp((0.96 - Math.abs(v)) / 0.16, 0, 1);
      const alpha = clamp((Math.pow(outer, 1.35) * (0.55 + 0.45 * n) + coreBoost) * border, 0, 1);
      const heat = clamp(1 - r * 0.9 + coreBoost * 0.5, 0, 1);
      const o = (y * size + x) * 4;
      data[o] = 255;
      data[o + 1] = Math.round(clamp(0.54 + 0.46 * heat, 0, 1) * 255);
      data[o + 2] = Math.round(clamp(0.14 + 0.68 * heat * heat, 0, 1) * 255);
      data[o + 3] = Math.round(alpha * 255);
    }
  }
  return { data, width: size, height: size };
}

/** Soft-edged round dot for a shell seen from behind. */
function buildShellDotTexture(size: number): Uint8Array {
  const data = new Uint8Array(size * size * 4).fill(255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot(((x + 0.5) / size) * 2 - 1, ((y + 0.5) / size) * 2 - 1);
      data[(y * size + x) * 4 + 3] = Math.round(clamp((1 - r) / 0.45, 0, 1) * 255);
    }
  }
  return data;
}

/** Slender glowing driving-band streak texture for flying artillery shells. */
function buildTracerTexture(size: number): {
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
} {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size; // 0 = tail, 1 = glowing shell head
    for (let x = 0; x < size; x++) {
      const u = ((x + 0.5) / size) * 2 - 1;
      const width = 0.16 + 0.28 * Math.pow(v, 0.8);
      const across = Math.abs(u) / width;
      const streak =
        Math.exp(-across * across * 3.0) * Math.pow(v, 1.1) * clamp((1 - v) / 0.08, 0, 1);
      const head = Math.exp(-((u * 3.2) ** 2 + ((v - 0.88) * 6.0) ** 2));
      const alpha = clamp(streak + head * 0.9, 0, 1);
      const o = (y * size + x) * 4;
      data[o] = 255;
      data[o + 1] = Math.round(clamp(0.6 + 0.4 * head, 0, 1) * 255);
      data[o + 2] = Math.round(clamp(0.2 + 0.65 * head, 0, 1) * 255);
      data[o + 3] = Math.round(alpha * 255);
    }
  }
  return { data, width: size, height: size };
}
