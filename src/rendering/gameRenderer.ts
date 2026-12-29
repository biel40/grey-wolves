import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';
import type { ActionSource } from '../core/input/actions.ts';
import type { Disposable } from '../core/lifecycle.ts';
import {
  IMPACT_PROFILES,
  type ImpactDiagnostics,
  type ImpactInspectView,
  type ImpactProfileId,
  type ImpactTestKind,
} from '../core/navalImpactRegistry.ts';
import {
  createSubmarineScreenProjection,
  type SubmarineScreenProjection,
} from '../core/submarineProjection.ts';
import {
  DEFAULT_GRAPHICS_QUALITY,
  DEFAULT_LIGHTING_PRESET,
  type GraphicsQuality,
  type LightingPreset,
} from '../core/visualSettings.ts';
import { DEFAULT_BATHYMETRY_CONFIG, type BathymetryConfig } from '../simulation/bathymetry.ts';
import { SUBMARINE_TARGET_ID, type ArtilleryEvent } from '../simulation/navalArtillery.ts';
import type { SimulationSnapshot, TorpedoDoorState } from '../simulation/types.ts';
import { CameraCollisionSolver } from './cameraCollision/solver.ts';
import {
  DEFAULT_CAMERA_COLLISION_CONFIG,
  type CameraCollisionConfig,
  type CameraCollisionDiagnostics,
} from './cameraCollision/types.ts';
import { VesselColliderSync } from './cameraCollision/vesselSync.ts';
import { CameraRig, type CameraMode } from './cameraRig.ts';
import type { DeckGunCamera } from './deckGunCamera.ts';
import {
  CameraWetnessController,
  type CameraWetnessConfig,
  type CameraWetnessState,
} from './cameraWetness.ts';
import { CameraWetnessPass } from './cameraWetnessPass.ts';
import { createPose, interpolatePose } from './coordinates.ts';
import { Environment } from './environment.ts';
import { ImplosionEffects } from './implosionFx.ts';
import {
  atlanticNight,
  getLightingConfig,
  LightingBlend,
  type LightingConfig,
} from './lighting.ts';
import { ArtilleryEffects } from './naval/artilleryFx.ts';
import { CollisionFeedback, type BoatShudder } from './naval/collisionFeedback.ts';
import { DepthChargeRenderer } from './naval/depthChargeRenderer.ts';
import { AircraftRenderer } from './aviation/aircraftRenderer.ts';
import { NavalEffects, type NavalAmbience, type NavalSoundSink } from './naval/navalEffects.ts';
import { NavalSandbox } from './naval/navalSandbox.ts';
import type { SinkingPhase } from './naval/sinkingController.ts';
import { DEFAULT_OCEAN_OPTIONS, Ocean } from './ocean.ts';
import {
  computeDepthLighting,
  createDepthLightSample,
  type OceanOpticalConfig,
  type OceanOpticalOverrides,
} from './oceanOptics.ts';
import { PeriscopeOpticsPass } from './periscopeOpticsPass.ts';
import { getQualityProfile } from './quality.ts';
import { SeabedRenderer } from './seabed.ts';
import { NavalFleetRenderer } from './ships/fleetRenderer.ts';
import {
  TorpedoRenderer,
  type ActiveTorpedoAudioEmitter,
  type TorpedoLaunchFxConfig,
} from './torpedoRenderer.ts';
import {
  TorpedoTubeController,
  type TorpedoTubeAnimConfig,
  type TorpedoTubeEventKind,
  type TorpedoTubeIndex,
} from './uboat/torpedoTubeStateMachine.ts';
import { Uboat } from './uboat/uboat.ts';
import { projectScarToUboatSurface, SubmarineDamageEffects } from './uboat/submarineDamageFx.ts';
import { UnderwaterAtmospherePass } from './underwaterAtmospherePass.ts';
import { NavigationGizmos } from './debug/navigationGizmos.ts';
import { DieselExhaustSystem } from './dieselExhaustSystem.ts';
import { DiveEffects } from './diveEffects.ts';
import {
  computeUnderwaterBlend,
  DEFAULT_DIVE_VISUAL_CONFIG,
  type UnderwaterBlend,
} from './diveVisuals.ts';
import { UnderwaterParticles } from './underwaterParticles.ts';
import { SurfaceWake } from './wake.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight } from './waves.ts';

const FORWARD = new Vector3(0, 0, 1);

/** Fraction of a lighting blend between PBR environment cube rebuilds (CPU, 64 px faces). */
const BLEND_CUBE_STEP = 0.08;

export interface GameRendererOptions {
  readonly fixedDtS: number;
  readonly attachCameraControls: boolean;
  readonly quality?: GraphicsQuality;
  readonly lighting?: LightingPreset;
  readonly atlanticFogDensity?: number;
  readonly bathymetry?: BathymetryConfig;
  readonly torpedoTubeConfig?: Partial<TorpedoTubeAnimConfig>;
  readonly torpedoLaunchFxConfig?: TorpedoLaunchFxConfig;
  readonly cameraWetnessConfig?: CameraWetnessConfig;
  readonly cameraCollisionConfig?: CameraCollisionConfig;
}

/** Synchronized spatial audio event emitted by an individual torpedo tube's state machine. */
export interface TorpedoTubeAudioEvent {
  readonly kind: TorpedoTubeEventKind;
  readonly tube: TorpedoTubeIndex;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly concurrentMoving: number;
}

/** Active camera eye and view direction (world space), refreshed every rendered frame. */
export interface ListenerPose {
  x: number;
  y: number;
  z: number;
  forwardX: number;
  forwardY: number;
  forwardZ: number;
}

export type { ImpactDiagnostics, ImpactInspectView, ImpactTestKind };

export interface RenderStats {
  readonly fps: number;
  readonly activeMeshes: number;
  readonly totalVertices: number;
  readonly renderWidth: number;
  readonly renderHeight: number;
  readonly hardwareScaling: number;
  readonly navalParticles: number;
  readonly navalExplosions: number;
}

/**
 * Owns one Babylon Scene for a game session. Reads simulation snapshots and turns
 * them into visuals; never writes simulation state. dispose() releases the scene and
 * everything in it (meshes, materials, textures, camera inputs).
 */
export class GameRenderer implements Disposable {
  readonly scene: Scene;
  readonly #engine: AbstractEngine;
  readonly #options: GameRendererOptions;
  readonly #isHeadless: boolean;
  readonly #environment: Environment;
  readonly #ocean: Ocean;
  readonly #seabed: SeabedRenderer;
  readonly #submarine: Uboat;
  readonly #submarineDamageFx: SubmarineDamageEffects;
  readonly #wake: SurfaceWake;
  readonly #diveEffects: DiveEffects;
  readonly #dieselExhaust: DieselExhaustSystem;
  readonly #navigationGizmos: NavigationGizmos;
  readonly #underwaterParticles: UnderwaterParticles;
  readonly #underwaterPass: UnderwaterAtmospherePass;
  readonly #cameraWetness: CameraWetnessController;
  readonly #cameraWetnessPass: CameraWetnessPass;
  readonly #implosionFx: ImplosionEffects;
  readonly #waterBlend: UnderwaterBlend = { water: 0, light: 1, deep: 0 };
  readonly #depthLight = createDepthLightSample();
  #cameraDepthM = 0;
  readonly #naval: NavalEffects;
  readonly #artillery: ArtilleryEffects;
  readonly #depthCharges: DepthChargeRenderer;
  readonly #aircraft: AircraftRenderer;
  #lastCrashS = -1;
  readonly #fleet: NavalFleetRenderer;
  readonly #torpedoes: TorpedoRenderer;
  readonly #tubes: TorpedoTubeController;
  readonly #cameraCollision: CameraCollisionSolver;
  readonly #colliderSync: VesselColliderSync;
  readonly #cameraRig: CameraRig;
  readonly #collisionFeedback = new CollisionFeedback();
  #cameraCollisionDebugHook: ((solver: CameraCollisionSolver) => void) | null = null;
  readonly #periscopeOptics: PeriscopeOpticsPass;
  readonly #pose = createPose();
  readonly #listener: ListenerPose = { x: 0, y: 0, z: 0, forwardX: 0, forwardY: 0, forwardZ: 1 };
  readonly #forward = new Vector3();
  readonly #muzzlePos = new Vector3();
  readonly #subCenter = new Vector3();
  readonly #tmpImpactLocal = new Vector3();
  readonly #tmpImpactWorld = new Vector3();
  readonly #tmpImpactNorm = new Vector3();
  readonly #tmpEye = new Vector3();
  #impactTestCounter = 0;
  readonly #submarineProjection: SubmarineScreenProjection = createSubmarineScreenProjection();
  readonly #tubeAudioEvents: Array<{
    kind: TorpedoTubeEventKind;
    tube: TorpedoTubeIndex;
    x: number;
    y: number;
    z: number;
    concurrentMoving: number;
  }> = [];
  #tubeAudioEventCount = 0;
  readonly #seenTorpedoIds = new Set<number>();
  #lastDoorState: TorpedoDoorState | null = null;
  #lastDepthChargeEventId = 0;
  #primedDepthCharges = false;
  /** Decaying impact/concussion shock level in [0, 1] exposed for HUD instrument tremor. */
  #impactShockLevel = 0;
  /** Fixed world-space pool tracking localized underwater blast turbidity & pressure-wave origins. */
  readonly #uwBlastVolumes: Array<{
    active: boolean;
    x: number;
    y: number;
    z: number;
    radiusM: number;
    intensity: number;
    ageS: number;
    lifeS: number;
  }> = Array.from({ length: 4 }, () => ({
    active: false,
    x: 0,
    y: -20,
    z: 0,
    radiusM: 42,
    intensity: 0,
    ageS: 0,
    lifeS: 9,
  }));
  #uwBlastCursor = 0;
  #uwBlastTurbidity = 0;
  #uwBlastDistortion = 0;
  #uwBlastScreenU = 0.5;
  #uwBlastScreenV = 0.5;
  #cameraMotionScale = 1;
  #sandbox: NavalSandbox | null = null;
  #quality: GraphicsQuality;
  #lighting: LightingPreset;
  readonly #blend: LightingBlend;
  /** Blend amount the PBR environment cube was last rebuilt at (`NaN` = at a preset keyframe). */
  #cubeAmount = Number.NaN;
  #disposed = false;

  constructor(engine: AbstractEngine, options: GameRendererOptions) {
    this.#engine = engine;
    this.#options = options;
    this.#isHeadless = !engine.getRenderingCanvas();
    this.#quality = options.quality ?? DEFAULT_GRAPHICS_QUALITY;
    this.#lighting = options.lighting ?? DEFAULT_LIGHTING_PRESET;

    const profile = getQualityProfile(this.#quality);
    const lighting =
      options.atlanticFogDensity !== undefined && this.#lighting === 'night'
        ? atlanticNight(options.atlanticFogDensity)
        : getLightingConfig(this.#lighting);
    this.#blend = new LightingBlend(this.#lighting === 'night' ? lighting : undefined);

    const scene = new Scene(engine);
    scene.skipPointerMovePicking = true;
    scene.skipPointerDownPicking = true;
    scene.skipPointerUpPicking = true;
    this.scene = scene;

    this.#ocean = new Ocean(
      scene,
      profile,
      lighting,
      lighting.blackout ? { ...DEFAULT_OCEAN_OPTIONS, sizeM: 22000 } : DEFAULT_OCEAN_OPTIONS,
    );
    if (lighting.blackout)
      this.#ocean.setOpticalOverrides({
        underwaterAmbientIntensity: 0.91,
        causticsIntensity: 0.09,
        sunRayIntensity: 0.085,
        particleDensity: 0.55,
      });
    this.#seabed = new SeabedRenderer(
      scene,
      profile,
      lighting,
      options.bathymetry ?? DEFAULT_BATHYMETRY_CONFIG,
      undefined,
      this.#ocean.optics,
    );
    this.#submarine = new Uboat(
      scene,
      profile,
      lighting,
      this.#isHeadless,
      undefined,
      undefined,
      this.#ocean.optics,
    );
    this.#submarineDamageFx = new SubmarineDamageEffects(
      scene,
      this.#submarine.visualRoot,
      profile,
      lighting,
    );
    this.#wake = new SurfaceWake(scene, profile, lighting);
    this.#diveEffects = new DiveEffects(scene, this.#submarine.mesh, profile, lighting);
    this.#dieselExhaust = new DieselExhaustSystem(
      scene,
      this.#submarine.visualRoot,
      profile,
      lighting,
    );
    this.#navigationGizmos = new NavigationGizmos(scene);
    this.#underwaterParticles = new UnderwaterParticles(scene, profile, lighting);
    this.#underwaterPass = new UnderwaterAtmospherePass(this.#isHeadless);
    this.#underwaterPass.syncFromOptics(this.#ocean.optics, lighting, this.#ocean.opticalConfig);
    this.#cameraWetness = new CameraWetnessController(options.cameraWetnessConfig);
    this.#cameraWetnessPass = new CameraWetnessPass(this.#isHeadless, profile, lighting);
    this.#implosionFx = new ImplosionEffects(scene, profile, lighting);
    this.#naval = new NavalEffects(scene, this.#ocean, profile, lighting);
    this.#artillery = new ArtilleryEffects(
      scene,
      this.#naval,
      profile,
      lighting,
      undefined,
      undefined,
      this.#ocean,
    );
    this.#depthCharges = new DepthChargeRenderer(
      scene,
      profile,
      lighting,
      DEFAULT_WAVE_COMPONENTS,
      this.#ocean.optics,
    );
    this.#aircraft = new AircraftRenderer(scene);
    this.#fleet = new NavalFleetRenderer(
      scene,
      profile,
      lighting,
      this.#isHeadless,
      this.#naval,
      this.#ocean,
    );
    this.#torpedoes = new TorpedoRenderer(
      scene,
      profile,
      lighting,
      DEFAULT_WAVE_COMPONENTS,
      options.torpedoLaunchFxConfig,
      this.#ocean.optics,
    );
    this.#tubes = new TorpedoTubeController(options.torpedoTubeConfig);
    this.#cameraCollision = new CameraCollisionSolver(
      options.cameraCollisionConfig ?? DEFAULT_CAMERA_COLLISION_CONFIG,
    );
    this.#colliderSync = new VesselColliderSync(this.#cameraCollision);
    this.#cameraRig = new CameraRig(scene, this.#submarine.mesh, {
      attachControls: options.attachCameraControls,
      uboat: this.#submarine,
      collisionSolver: this.#cameraCollision,
    });
    this.#periscopeOptics = new PeriscopeOpticsPass(this.#cameraRig.station.camera, {
      quality: this.#quality,
    });
    if (lighting.blackout) {
      // Open over the quarter looking through the boat towards the moonlit approach.
      this.#cameraRig.camera.alpha =
        Math.atan2(lighting.sunDirection.z, lighting.sunDirection.x) - 0.31;
      this.#cameraRig.camera.beta = 1.39;
    }
    this.#environment = new Environment(scene, this.#cameraRig.camera.maxZ * 0.8, lighting);
  }

  /** Centralized camera collision solver (domain control, tests, dev visualizer). */
  get cameraCollision(): CameraCollisionSolver {
    return this.#cameraCollision;
  }

  /** Latest per-frame camera collision diagnostics. */
  get cameraCollisionDiagnostics(): Readonly<CameraCollisionDiagnostics> {
    return this.#cameraCollision.diagnostics;
  }

  /** Dev-only hook called right after camera collision resolution each frame. */
  setCameraCollisionDebugHook(hook: ((solver: CameraCollisionSolver) => void) | null): void {
    this.#cameraCollisionDebugHook = hook;
  }

  /** Switches to an external cinematic orbit framing around the submarine (e.g. implosion). */
  frameImplosionCinematic(): void {
    this.#cameraRig.frameExternalCinematic();
    this.#periscopeOptics.setActive(false);
  }

  /** Active procedural seabed chunks (diagnostics and tests). */
  get seabedChunkCount(): number {
    return this.#seabed.activeChunkCount;
  }

  /** Pooled dive effects (diagnostics and tests). */
  get diveEffects(): DiveEffects {
    return this.#diveEffects;
  }

  /** Diesel exhaust smoke (diagnostics and tests). */
  get dieselExhaust(): DieselExhaustSystem {
    return this.#dieselExhaust;
  }

  /** True while the active camera sees the underwater atmosphere. */
  get cameraUnderwater(): boolean {
    return this.#environment.underwater;
  }

  /** Camera eye water blend (0 = air, 1 = underwater), smoothed across the waterline band. */
  get cameraWaterBlend(): number {
    return this.#waterBlend.water;
  }

  /** Active camera depth below the dynamic local wave surface (m; negative = above water). */
  get cameraDepthM(): number {
    return this.#cameraDepthM;
  }

  /** Live camera lens water-crossing animation state (droplets, runoff sheet, entry surge). */
  get cameraWetness(): CameraWetnessState {
    return this.#cameraWetness.state;
  }

  /** Active resolved North Atlantic ocean optical configuration. */
  get oceanOpticalConfig(): OceanOpticalConfig {
    return this.#ocean.opticalConfig;
  }

  /** Applies runtime ocean optical overrides (turbidity, sun rays, caustics, refraction, particles). */
  setOceanOpticalOverrides(overrides?: OceanOpticalOverrides): void {
    if (this.#disposed) return;
    this.#ocean.setOpticalOverrides(overrides);
    this.#underwaterPass.syncFromOptics(
      this.#ocean.optics,
      this.#environment.lighting,
      this.#ocean.opticalConfig,
    );
  }

  /** Positions Free Roam camera directly at `eye` looking toward `target` (validation / inspection). */
  inspectFrom(eye: Vector3, target: Vector3): boolean {
    const entered = this.#cameraRig.inspectFrom(eye, target);
    this.#periscopeOptics.setActive(false);
    return entered;
  }

  /** Active camera position and direction for spatial audio. */
  get listenerPose(): Readonly<ListenerPose> {
    return this.#listener;
  }

  /** Latest World -> Clip/NDC projection of the submarine's 3D center for the active camera. */
  get submarineProjection(): Readonly<SubmarineScreenProjection> {
    return this.#submarineProjection;
  }

  /** Strongest fire and bubble sources for ambience audio. */
  get navalAmbience(): Readonly<NavalAmbience> {
    return this.#naval.ambience;
  }

  /** Naval gunfire presentation (diagnostics and tests). */
  get artilleryEffects(): ArtilleryEffects {
    return this.#artillery;
  }

  /** Live naval explosions (diagnostics and tests). */
  get navalExplosions(): number {
    return this.#naval.activeExplosions;
  }

  /** Active 3D rendered depth-charge drums (diagnostics & tests). */
  get activeDepthChargeMeshes(): number {
    return this.#depthCharges.activeCount;
  }

  /** Total live naval + impact + depth-charge particles (debug telemetry). */
  get activeNavalParticles(): number {
    return (
      this.#naval.activeParticles +
      this.#artillery.activeParticles +
      this.#depthCharges.activeParticles +
      this.#diveEffects.activeParticles +
      this.#dieselExhaust.activeParticles +
      this.#underwaterParticles.activeParticles
    );
  }

  /** Sets accessibility camera motion multiplier in [0, 1] (scales blast shake & stress vibration). */
  setCameraMotionScale(scale: number): void {
    this.#cameraMotionScale = Math.min(1, Math.max(0, Number.isFinite(scale) ? scale : 1));
    this.#cameraRig.setMotionScale(this.#cameraMotionScale);
  }

  /** Current decaying hull/concussion shock level in [0, 1] for HUD instrument vibration. */
  get impactShockLevel(): number {
    return this.#impactShockLevel;
  }

  /** Current decaying periscope optical vibration level in [0, 1]. */
  get periscopeOpticalShock(): number {
    return this.#cameraRig.periscopeOpticalShock;
  }

  /** Current audiovisual impact telemetry (dev impact test panel & tests). */
  get impactDiagnostics(): ImpactDiagnostics {
    return {
      surfaceImpacts: this.#naval.activeSurfaceImpacts,
      waterColumns: this.#naval.activeWaterColumns,
      underwaterExplosions: this.#naval.activeUnderwaterExplosions,
      metalFragments: this.#naval.activeMetalFragments,
      submarineScars: this.#submarineDamageFx.activeScarCount,
      textureCategories: this.#naval.impactTextureStatus(),
    };
  }

  /**
   * Triggers a single repeatable audiovisual impact test right on or beside the submarine
   * without touching gameplay state (dev impact panel & tests).
   */
  triggerImpactTest(kind: ImpactTestKind): void {
    if (this.#disposed) return;
    const n = ++this.#impactTestCounter;
    this.#submarine.mesh.computeWorldMatrix(true);
    const world = this.#submarine.mesh.getWorldMatrix();
    const subPos = this.#submarine.mesh.position;

    if (kind === 'lightHull' || kind === 'heavyHull' || kind === 'deck') {
      const side = n % 2 === 0 ? -1 : 1;
      const along = (((n * 7) % 5) - 2) * 4.5;
      const zone = kind === 'deck' ? (n % 2 === 0 ? 'conningTower' : 'midships') : 'midships';
      const localX =
        kind === 'deck' ? (zone === 'conningTower' ? side * 1.4 : side * 0.4) : side * 2.8;
      const localY = kind === 'deck' ? (zone === 'conningTower' ? 2.8 : 1.75) : 0.72;
      const localZ =
        kind === 'deck' ? (zone === 'conningTower' ? 1.8 : 7.5 + (n % 3) * 2.2) : along;
      const surf = projectScarToUboatSurface(localX, localY, localZ, zone);
      this.#tmpImpactLocal.set(surf.x, surf.y, surf.z);
      Vector3.TransformCoordinatesToRef(this.#tmpImpactLocal, world, this.#tmpImpactWorld);
      Vector3.TransformNormalFromFloatsToRef(surf.nx, surf.ny, surf.nz, world, this.#tmpImpactNorm);
      this.#tmpImpactNorm.normalize();

      const profileId: ImpactProfileId =
        kind === 'lightHull'
          ? 'shell-hull-light'
          : kind === 'deck'
            ? 'shell-deck'
            : 'shell-hull-heavy';
      const severity = kind === 'lightHull' ? 0.62 : kind === 'deck' ? 0.92 : 1.18;
      this.#naval.spawnSurfaceImpact({
        profileId,
        x: this.#tmpImpactWorld.x,
        y: this.#tmpImpactWorld.y,
        z: this.#tmpImpactWorld.z,
        nx: this.#tmpImpactNorm.x,
        ny: this.#tmpImpactNorm.y,
        nz: this.#tmpImpactNorm.z,
        severity,
        waterline: kind === 'heavyHull' && n % 3 === 0,
        seed: n * 137 + 19,
      });
      this.#submarineDamageFx.addPreviewScar(
        surf.x,
        surf.y,
        surf.z,
        zone,
        severity,
        kind === 'heavyHull' || (kind === 'deck' && n % 2 === 0),
      );
      this.#submarine.applyImpactImpulse(
        IMPACT_PROFILES[profileId].hullImpulse * severity,
        surf.x,
        surf.y,
        surf.z,
        false,
      );
      return;
    }

    // Offset abeam of the submarine in its local frame so water/underwater tests always stay framed.
    const side = n % 2 === 0 ? -1 : 1;
    const distAbeam = kind === 'nearMiss' ? 11.5 : kind === 'underwater' ? 15 : 22;
    const along = (((n * 5) % 5) - 2) * 5.5;
    this.#tmpImpactLocal.set(side * distAbeam, 0, along);
    Vector3.TransformCoordinatesToRef(this.#tmpImpactLocal, world, this.#tmpImpactWorld);

    if (kind === 'water' || kind === 'nearMiss') {
      const profileId = kind === 'nearMiss' ? 'near-miss-water' : 'shell-water';
      const scale = kind === 'nearMiss' ? 1.12 : 1.05;
      this.#naval.spawnWaterColumn({
        profileId,
        x: this.#tmpImpactWorld.x,
        z: this.#tmpImpactWorld.z,
        scale,
        seed: n * 173 + 29,
      });
      if (kind === 'nearMiss') {
        this.#submarine.applyImpactImpulse(
          IMPACT_PROFILES['near-miss-water'].hullImpulse,
          side * 3.0,
          0.2,
          along,
          false,
        );
      }
      return;
    }

    // Dedicated underwater explosion beneath and beside the submarine.
    const subDepthM = Math.max(4.5, -subPos.y + 4.5);
    const detDepthM = Math.max(10, subDepthM + 6.5);
    this.#naval.spawnUnderwaterExplosion({
      x: this.#tmpImpactWorld.x,
      depthM: detDepthM,
      z: this.#tmpImpactWorld.z,
      scale: 1.08,
      seed: n * 211 + 43,
    });
    this.#recordUnderwaterBlastVolume(
      this.#tmpImpactWorld.x,
      -detDepthM,
      this.#tmpImpactWorld.z,
      1.08,
    );
    this.#naval.spawnHullBlastTurbulence(
      subPos.x,
      subPos.y,
      subPos.z,
      this.#submarine.mesh.rotation.y,
      0.92,
    );
    this.#submarine.applyImpactImpulse(
      IMPACT_PROFILES['underwater-explosion'].hullImpulse * 0.92,
      side * 3.0,
      -2.2,
      along,
      true,
    );
    this.#cameraRig.addSubmarineBlastShock(0.88);
  }

  /** Clears active impact VFX, cosmetic preview scars and hull vibrations (dev reset). */
  clearImpactTests(): void {
    if (this.#disposed) return;
    this.#naval.clear();
    this.#artillery.clear();
    this.#submarineDamageFx.clearPreviewScars();
    this.#submarine.resetImpactResponse();
    for (let i = 0; i < this.#uwBlastVolumes.length; i++) {
      this.#uwBlastVolumes[i]!.active = false;
    }
    this.#uwBlastTurbidity = 0;
    this.#uwBlastDistortion = 0;
  }

  /** Moves the camera to an inspection angle around the submarine (dev impact panel). */
  inspectImpactView(view: ImpactInspectView): boolean {
    if (this.#disposed) return false;
    if (view === 'orbit') {
      this.setCameraMode('orbit');
      return false;
    }
    this.#submarine.mesh.computeWorldMatrix(true);
    const world = this.#submarine.mesh.getWorldMatrix();
    if (view === 'closeup') {
      this.#tmpImpactLocal.set(16, 4.2, 6);
      this.#tmpImpactNorm.set(0, 1.2, 2);
    } else if (view === 'deck') {
      this.#tmpImpactLocal.set(9.5, 9.5, 13);
      this.#tmpImpactNorm.set(0, 1.8, 3);
    } else if (view === 'waterline') {
      this.#tmpImpactLocal.set(34, 2.2, 10);
      this.#tmpImpactNorm.set(0, 1.4, 0);
    } else {
      // Underwater inspection looking up at the submarine keel & detonation volume.
      this.#tmpImpactLocal.set(24, -11.5, 8);
      this.#tmpImpactNorm.set(0, -6.5, 0);
    }
    Vector3.TransformCoordinatesToRef(this.#tmpImpactLocal, world, this.#tmpEye);
    Vector3.TransformCoordinatesToRef(this.#tmpImpactNorm, world, this.#tmpImpactWorld);
    return this.inspectFrom(this.#tmpEye, this.#tmpImpactWorld);
  }

  /** Dev inspection: funnel smoke emitter markers on every ship. */
  setShipDebugMarkers(visible: boolean): void {
    this.#fleet.setDebugMarkersVisible(visible);
  }

  /** Sinking presentation phase of a ship (null if unknown). */
  shipPhase(id: string): SinkingPhase | null {
    return this.#fleet.phaseOf(id);
  }

  /** Development-only naval VFX sandbox controls (cosmetic; never touches gameplay). */
  get navalSandbox(): NavalSandbox {
    this.#sandbox ??= new NavalSandbox(this.#fleet, this.#cameraRig, this.#naval);
    return this.#sandbox;
  }

  /** Per-tube deterministic visual/audio state machine controller (Tubes I–V). */
  get torpedoTubes(): TorpedoTubeController {
    return this.#tubes;
  }

  /** Hands this frame's synchronized per-tube audio events (world muzzle positions) to `sink`. */
  drainTorpedoAudioEvents(sink: (event: TorpedoTubeAudioEvent) => void): void {
    for (let i = 0; i < this.#tubeAudioEventCount; i++) {
      const ev = this.#tubeAudioEvents[i];
      if (ev) sink(ev);
    }
    this.#tubeAudioEventCount = 0;
  }

  /** Reports world muzzle positions of all currently active (moving or firing) torpedo tubes (allocation-free). */
  forEachMovingTorpedoTube(
    sink: (tube: TorpedoTubeIndex, x: number, y: number, z: number) => void,
  ): void {
    const tubes = this.#tubes.tubes;
    for (let i = 0; i < tubes.length; i++) {
      const t = tubes[i];
      if (!t || (!t.moving && t.state !== 'FIRING')) continue;
      this.#submarine.getTorpedoMuzzleWorldPosition(t.tube, this.#muzzlePos);
      sink(t.tube, this.#muzzlePos.x, this.#muzzlePos.y, this.#muzzlePos.z);
    }
  }

  /** Reports world tail positions of all active running torpedoes for propulsion audio. */
  forEachTorpedoPropulsion(sink: (emitter: ActiveTorpedoAudioEmitter) => void): void {
    this.#torpedoes.forEachAudioEmitter(sink);
  }

  /** Hands this frame's naval sound cues (world positions) to `sink`. */
  drainNavalSounds(sink: NavalSoundSink): void {
    this.#naval.drainSounds(sink);
    this.#artillery.drainSounds(sink);
  }

  readonly #onTorpedoLaunched = (tube: TorpedoTubeIndex): void => {
    const snap = this.#tubes.getTube(tube);
    if (snap.state === 'CLOSED' || snap.state === 'OPENING') {
      this.#tubes.snapToState(tube, true, true);
    } else if (snap.state === 'EMPTY_OPEN') {
      // Defensive sync if a reload completed on the exact same tick as launch.
      this.#tubes.reloadTube(tube);
    }
    this.#tubes.fireTube(tube);
  };

  get cameraMode(): CameraMode {
    return this.#cameraRig.mode;
  }

  get isFreeRoam(): boolean {
    return this.#cameraRig.isFreeRoam;
  }

  get freeRoamSpeedMps(): number {
    return this.#cameraRig.freeRoamSpeedMps;
  }

  get quality(): GraphicsQuality {
    return this.#quality;
  }

  get lighting(): LightingPreset {
    return this.#lighting;
  }

  toggleFreeRoam(): CameraMode {
    const mode = this.#cameraRig.toggleFreeRoam();
    this.#periscopeOptics.setActive(mode === 'periscope');
    return mode;
  }

  cycleCamera(): CameraMode {
    const mode = this.#cameraRig.cycleMode();
    this.#periscopeOptics.setActive(mode === 'periscope');
    return mode;
  }

  /** Selects a camera (follow modes, Free Roam, bridge or periscope view). */
  setCameraMode(mode: CameraMode): void {
    this.#cameraRig.setMode(mode);
    this.#periscopeOptics.setActive(this.#cameraRig.mode === 'periscope');
  }

  /** Leaves Free Roam or a station view for the last external follow camera. */
  returnToFollowCamera(): void {
    this.#cameraRig.returnToFollow();
    this.#periscopeOptics.setActive(false);
  }

  /** Shared WebGL periscope optical post-process pass (active strictly in periscope mode). */
  get periscopeOptics(): PeriscopeOpticsPass {
    return this.#periscopeOptics;
  }

  /** Keeps the GPU periscope optical aperture aligned above the bottom HUD command strip. */
  setPeriscopeBottomInset(insetPx: number): void {
    this.#periscopeOptics.setBottomInsetPx(insetPx);
  }

  /** Bridge/periscope line of sight relative to the bow, degrees. */
  get opticBearingDeg(): number {
    return this.#cameraRig.station.relativeBearingDeg;
  }

  /** Bridge/periscope vertical elevation angle, degrees. */
  get opticPitchDeg(): number {
    return this.#cameraRig.station.pitchDeg;
  }

  /** Current bridge/periscope magnification (1 when no optic is in use). */
  get opticMagnification(): number {
    return this.#cameraRig.isStationView ? this.#cameraRig.station.magnification : 1;
  }

  get binoculars(): boolean {
    return this.#cameraRig.station.binoculars;
  }

  /** Cycles periscope magnification, or toggles binoculars on the bridge. */
  cycleOpticZoom(): void {
    this.#cameraRig.station.cycleZoom();
  }

  setBinoculars(on: boolean): void {
    this.#cameraRig.station.setBinoculars(on);
  }

  /** Trains the bridge/periscope optic to a bearing relative to the bow, degrees. */
  setOpticBearing(relativeDeg: number): void {
    this.#cameraRig.station.setRelativeBearing(relativeDeg);
  }

  /** True while the Deck Gun station is using the elevating optical sight (2.5x / 5x). */
  get deckGunOpticalView(): boolean {
    return this.#cameraRig.deckGun?.opticalView ?? false;
  }

  /** Current Deck Gun sight magnification (1x normal view, 2.5x / 5x optical sight). */
  get deckGunMagnification(): number {
    return this.#cameraRig.deckGun?.magnification ?? 1;
  }

  /** Current Deck Gun vertical field of view, radians. */
  get deckGunFovRad(): number {
    return this.#cameraRig.deckGun?.fovRad ?? 0;
  }

  /** Actual barrel bore on screen in NDC (NaN when off-view); the view itself shows the order. */
  get deckGunBoreNdcX(): number {
    return this.#cameraRig.deckGun?.boreNdcX ?? Number.NaN;
  }

  get deckGunBoreNdcY(): number {
    return this.#cameraRig.deckGun?.boreNdcY ?? Number.NaN;
  }

  /** True while the mouse is captured for deck-gun aiming. */
  get deckGunPointerLocked(): boolean {
    return this.#cameraRig.deckGun?.pointerLocked ?? false;
  }

  /** Deck gun camera while its station is active (eye, line of sight, projection). */
  get deckGunCamera(): DeckGunCamera | null {
    const gun = this.#cameraRig.deckGun;
    return gun?.active ? gun : null;
  }

  /** Player multiplier for deck gun mouse and touch aiming (1 = default). */
  setDeckGunSensitivity(multiplier: number): void {
    this.#cameraRig.deckGun?.setSensitivity(multiplier);
  }

  stepDeckGunOpticalZoom(): void {
    this.#cameraRig.deckGun?.stepOpticalZoom();
  }

  cycleDeckGunZoom(): void {
    this.#cameraRig.deckGun?.cycleZoom();
  }

  toggleDeckGunOptics(): void {
    this.#cameraRig.deckGun?.toggleOpticalView();
  }

  consumeDeckGunAim(): { readonly azimuthDeg: number; readonly elevationDeg: number } | null {
    return this.#cameraRig.deckGun?.consumeAimUpdate() ?? null;
  }

  consumeDeckGunFire(): boolean {
    return this.#cameraRig.deckGun?.consumeFireRequested() ?? false;
  }

  setDeckGunDesiredAim(azimuthDeg: number, elevationDeg: number): void {
    this.#cameraRig.deckGun?.setDesiredAim(azimuthDeg, elevationDeg);
  }

  seedDeckGunCameraAim(azimuthDeg: number, elevationDeg: number, flak = false): void {
    this.#cameraRig.deckGun?.activate(azimuthDeg, elevationDeg, flak);
  }

  getDeckGunMuzzleWorld(outPos: Vector3, outDir: Vector3): boolean {
    return this.#submarine.getDeckGunMuzzleWorld(outPos, outDir);
  }

  readonly #resolveMuzzle = (
    shipId: string,
    mountId: string,
    outPos: Vector3,
    outDir: Vector3,
    barrelIndex?: number,
    outVel?: Vector3,
  ): boolean => {
    if (shipId === SUBMARINE_TARGET_ID) {
      if (outVel) outVel.setAll(0);
      return this.#submarine.getDeckGunMuzzleWorld(outPos, outDir, mountId === 'flak');
    }
    return this.#fleet.muzzleOf(shipId, mountId, outPos, outDir, barrelIndex, outVel);
  };

  readonly #onShipShellHit = (ev: ArtilleryEvent): void => {
    if (!ev.targetId || ev.damageZone === undefined) return;
    const power = (ev.caliberMm ?? 88) / 88;
    this.#fleet.notifyShellImpact(
      ev.targetId,
      ev.localX ?? 0,
      ev.localY ?? 2,
      ev.localZ ?? 0,
      ev.damageZone,
      Boolean(ev.fireIgnited),
      power,
    );
  };

  readonly #onSubmarineShellHit = (
    ev: ArtilleryEvent,
    profileId: ImpactProfileId,
    severity: number,
  ): void => {
    const impulse = IMPACT_PROFILES[profileId].hullImpulse * severity;
    this.#submarine.applyImpactImpulse(
      impulse,
      ev.localX ?? 0,
      ev.localY ?? 1,
      ev.localZ ?? 0,
      false,
    );
    this.#impactShockLevel = Math.min(1, Math.max(this.#impactShockLevel, impulse * 0.95));
  };

  readonly #onHullContact: BoatShudder = (shake, aboard, localX, localY, localZ, underwater) => {
    this.#cameraRig.addBlastShake(shake, underwater ? 'underwater' : 'impact');
    if (!aboard) return;
    this.#cameraRig.addSubmarineBlastShock(shake);
    this.#submarine.applyImpactImpulse(shake, localX, localY, localZ, underwater);
    this.#impactShockLevel = Math.min(1, Math.max(this.#impactShockLevel, shake));
  };

  readonly #onSubmarineNearMiss = (ev: ArtilleryEvent, intensity: number): void => {
    const dx = ev.positionM.x - this.#pose.x;
    const dz = ev.positionM.z - this.#pose.z;
    const impulse = IMPACT_PROFILES['near-miss-water'].hullImpulse * (0.45 + 0.65 * intensity);
    this.#submarine.applyImpactImpulse(impulse, dx * 0.25, -0.5, dz * 0.25, false);
    this.#impactShockLevel = Math.min(1, Math.max(this.#impactShockLevel, impulse * 0.8));
  };

  /** Debug vectors (velocity, thrust, wave sampling points); developer tool only. */
  setNavigationVectors(on: boolean): void {
    this.#navigationGizmos.setEnabled(on);
  }

  get navigationVectors(): boolean {
    return this.#navigationGizmos.enabled;
  }

  setQuality(quality: GraphicsQuality): void {
    if (this.#disposed || this.#quality === quality) return;
    this.#quality = quality;
    const profile = getQualityProfile(quality);
    this.#periscopeOptics.setQuality(quality);
    this.#submarine.setQuality(profile, this.#isHeadless);
    this.#submarineDamageFx.setQuality(profile);
    this.#ocean.setQuality(profile);
    this.#underwaterPass.syncFromOptics(
      this.#ocean.optics,
      this.#environment.lighting,
      this.#ocean.opticalConfig,
    );
    this.#cameraWetnessPass.setQuality(profile);
    this.#seabed.setQuality(profile);
    this.#wake.setQuality(profile);
    this.#diveEffects.setQuality(profile);
    this.#dieselExhaust.setQuality(profile);
    this.#underwaterParticles.setQuality(profile);
    this.#implosionFx.setQuality(profile);
    this.#naval.setQuality(profile);
    this.#artillery.setQuality(profile);
    this.#depthCharges.setQuality(profile);
    this.#fleet.setQuality(profile);
    this.#torpedoes.setQuality(profile);
  }

  setLighting(preset: LightingPreset): void {
    if (this.#disposed || this.#lighting === preset) return;
    this.#lighting = preset;
    this.#cubeAmount = Number.NaN;
    this.#applyLighting(getLightingConfig(preset), true);
  }
  setLightingBlend(from: LightingPreset, to: LightingPreset, amount: number): void {
    if (this.#disposed) return;
    // Rebuild the reflection cube at keyframes and every `BLEND_CUBE_STEP` of a long blend.
    const refresh =
      this.#lighting !== from || !(Math.abs(amount - this.#cubeAmount) < BLEND_CUBE_STEP);
    if (refresh) this.#cubeAmount = amount;
    this.#lighting = from;
    this.#applyLighting(this.#blend.between(from, to, amount), refresh);
  }
  #applyLighting(lighting: LightingConfig, keyframe: boolean): void {
    this.#environment.applyLighting(lighting, keyframe);
    this.#ocean.applyLighting(lighting);
    this.#underwaterPass.syncFromOptics(this.#ocean.optics, lighting, this.#ocean.opticalConfig);
    this.#cameraWetnessPass.applyLighting(lighting);
    this.#seabed.applyLighting(lighting);
    this.#submarine.applyLighting(lighting);
    this.#submarineDamageFx.applyLighting(lighting);
    this.#wake.applyLighting(lighting);
    this.#diveEffects.applyLighting(lighting);
    this.#dieselExhaust.applyLighting(lighting);
    this.#underwaterParticles.applyLighting(lighting);
    this.#implosionFx.applyLighting(lighting);
    this.#naval.applyLighting(lighting);
    this.#artillery.applyLighting(lighting);
    this.#depthCharges.applyLighting(lighting);
    this.#fleet.applyLighting(lighting);
    this.#torpedoes.applyLighting(lighting);
  }

  /** Renders one frame interpolated between two consecutive snapshots. */
  render(
    previous: SimulationSnapshot,
    current: SimulationSnapshot,
    alpha: number,
    frameDtS: number,
    input?: ActionSource,
    timeScale = 1,
  ): void {
    if (this.#disposed) return;
    this.#engine.beginFrame();
    const pose = interpolatePose(
      previous.submarine,
      current.submarine,
      alpha,
      this.#options.fixedDtS,
      this.#pose,
    );
    const timeS = previous.timeS + (current.timeS - previous.timeS) * alpha;
    // Effects run on simulated time, so time compression speeds them up with the world.
    const simDt = current.paused ? 0 : frameDtS * timeScale;

    // 1. Sync per-tube deterministic visual state machine with simulation door orders,
    //    reloaded bow warheads and newly fired torpedoes BEFORE updating submarine meshes so the
    //    seated warhead hands off seamlessly to the emerging torpedo on the exact same frame.
    const doorState = current.submarine.torpedoDoorState;
    const bowTubes = current.submarine.torpedoSystem?.bowTubes;
    if (this.#lastDoorState === null) {
      const openNow = doorState === 'OPEN';
      for (let t = 1; t <= 5; t++) {
        const bowLoaded = t <= 4 && bowTubes ? bowTubes[t - 1]?.state === 'READY' : true;
        const loaded = t === 5 ? current.submarine.sternTorpedoesRemaining > 0 : bowLoaded;
        if (openNow || !loaded) {
          this.#tubes.snapToState(t as TorpedoTubeIndex, openNow, loaded);
        }
      }
    } else if (doorState !== this.#lastDoorState && !current.paused) {
      if (doorState === 'OPENING') {
        this.#tubes.openAll();
      } else if (doorState === 'CLOSING') {
        this.#tubes.forceCloseAll();
      }
    }
    this.#lastDoorState = doorState;
    if (bowTubes) {
      for (let i = 0; i < bowTubes.length; i++) {
        const slot = bowTubes[i];
        if (!slot || slot.state !== 'READY') continue;
        const tubeNum = slot.id as TorpedoTubeIndex;
        if (!this.#tubes.getTube(tubeNum).loaded) {
          this.#tubes.reloadTube(tubeNum);
        }
      }
    }
    for (let i = 0; i < current.torpedoes.length; i++) {
      const torp = current.torpedoes[i];
      if (!torp || this.#seenTorpedoIds.has(torp.id)) continue;
      this.#seenTorpedoIds.add(torp.id);
      const tubeNum: TorpedoTubeIndex =
        torp.tubeIndex ?? (torp.tubeSide === 'stern' ? 5 : torp.tubeSide === 'port' ? 2 : 1);
      this.#onTorpedoLaunched(tubeNum);
    }
    if (simDt > 0) this.#tubes.step(simDt);

    // 2. Update submarine pose, implosion deformation & independent tube meshes first so follow camera stays locked.
    const pressure = current.submarine.pressure;
    // A boat lost to shellfire or ramming founders; only a pressure or seabed failure implodes.
    if (
      pressure?.imploded &&
      pressure.implosion?.cause !== 'gunfire' &&
      pressure.implosion?.cause !== 'collision' &&
      !this.#implosionFx.triggered
    ) {
      this.#implosionFx.trigger(pose.x, -pose.depthM + 2.4, pose.z, pose.headingRad);
    }
    this.#implosionFx.update(pose.x, -pose.depthM + 2.4, pose.z, simDt);
    const hullInt = pressure?.hullIntegrity ?? 1;
    const preCollapseDeform =
      !pressure?.imploded && hullInt < 0.35 ? ((0.35 - hullInt) / 0.35) * 0.18 : 0;
    this.#submarine.setImplosionDeformation(
      Math.max(this.#implosionFx.collapseDeformation, preCollapseDeform),
    );
    this.#submarine.update(pose, timeS, simDt, this.#cameraRig.activePosition, this.#tubes.tubes);
    this.#submarineDamageFx.update(
      current.submarine.damage,
      pose.depthM,
      simDt,
      hullInt,
      pressure?.flooding ?? 0,
      Boolean(pressure?.imploded),
    );
    this.#submarine.applyFlak(current.submarine.flak, previous.submarine.flak, alpha, timeS);
    this.#submarine.applyDeckGun(
      current.submarine.deckGun,
      timeS,
      previous.submarine.deckGun,
      alpha,
    );

    // Subtle structural stress camera vibration (warning -> critical); stops after implosion.
    const stressVib =
      !current.paused && pressure && !pressure.imploded
        ? pressure.stressLevel === 'critical'
          ? 1.0
          : pressure.stressLevel === 'dangerous'
            ? 0.65
            : pressure.stressLevel === 'warning'
              ? 0.34
              : 0
        : 0;
    this.#cameraRig.setStressVibration(stressVib);

    // 3. Compute desired camera motion, update fleet transforms for the current frame,
    //    sync all vessel camera colliders, and resolve camera collisions before atmosphere/render.
    this.#periscopeOptics.setActive(this.#cameraRig.mode === 'periscope');
    this.#cameraRig.update(
      pose.headingRad,
      frameDtS,
      input,
      current.paused,
      pose.periscopeExtension,
    );
    this.#periscopeOptics.setOpticalShock(this.#cameraRig.periscopeOpticalShock, timeS);
    this.#fleet.update(
      current.ships,
      timeS,
      simDt,
      previous.ships,
      alpha,
      this.#cameraRig.activePosition,
      this.#cameraRig.mode === 'deckGun' ? this.deckGunMagnification : this.opticMagnification,
    );
    this.#colliderSync.sync(this.#submarine, this.#fleet);
    this.#cameraRig.resolveCollisions(current.paused ? 0 : frameDtS);
    this.#cameraCollisionDebugHook?.(this.#cameraCollision);
    const camPos = this.#cameraRig.activePosition;

    // 4. Transition surface <-> underwater atmosphere using dynamic local wave height at camera.
    const surfaceAtCam = sampleWaveHeight(camPos.x, camPos.z, timeS, DEFAULT_WAVE_COMPONENTS);
    const cameraDepthM = surfaceAtCam - camPos.y;
    this.#cameraDepthM = cameraDepthM;
    const opticsCfg = this.#ocean.opticalConfig;
    const blend = computeUnderwaterBlend(cameraDepthM, this.#waterBlend);
    const depthLight = computeDepthLighting(
      Math.max(0, cameraDepthM),
      this.#environment.lighting.sunDirection.y,
      opticsCfg,
      this.#depthLight,
    );
    this.#updateUnderwaterBlastVolumes(simDt, camPos, blend.water);
    const extraFog =
      Math.min(
        DEFAULT_DIVE_VISUAL_CONFIG.maxExtraUnderwaterFog,
        Math.max(0, cameraDepthM) * DEFAULT_DIVE_VISUAL_CONFIG.underwaterFogPerM,
      ) +
      this.#uwBlastTurbidity * 0.026;
    this.#environment.setSkyTime(timeS);
    this.#environment.setAtmosphere(
      blend.water,
      depthLight.scalar,
      extraFog,
      blend.deep ?? 0,
      cameraDepthM,
      opticsCfg,
    );
    // Distant/deep geometry fades into pure underwater volume colour (never air horizon haze).
    this.#ocean.optics.setFarField(blend.water, this.#environment.underwaterColor);
    this.#ocean.setUnderwater(this.#cameraRig.isUnderwater(surfaceAtCam));

    // 5. Re-centre ocean & procedural seabed chunks on the camera in Free Roam, or on the boat in follow mode.
    const focusX = this.#cameraRig.isFreeRoam ? camPos.x : pose.x;
    const focusZ = this.#cameraRig.isFreeRoam ? camPos.z : pose.z;
    this.#ocean.update(focusX, focusZ, timeS, camPos, cameraDepthM, surfaceAtCam);
    this.#underwaterPass.update(
      this.scene.activeCamera,
      cameraDepthM,
      timeS,
      this.#cameraRig.mode === 'periscope',
      this.#uwBlastDistortion * this.#cameraMotionScale,
      this.#uwBlastTurbidity,
      this.#uwBlastScreenU,
      this.#uwBlastScreenV,
    );
    const camMode = this.#cameraRig.mode;
    const camKey = camMode === 'orbit' || camMode === 'chase' ? 'external' : camMode;
    const wetnessState = this.#cameraWetness.update(
      cameraDepthM,
      current.paused ? 0 : frameDtS,
      camKey,
    );
    this.#cameraWetnessPass.update(
      this.scene.activeCamera,
      wetnessState,
      timeS,
      this.#underwaterPass.attached ? 1 : 0,
    );
    this.#seabed.update(focusX, focusZ, timeS, camPos, depthLight.scalar);
    this.#wake.update(pose, this.#submarine.surfaceFactor, timeS, simDt);
    this.#diveEffects.update(pose, timeS, simDt);
    this.#dieselExhaust.update(
      current.submarine.propulsion,
      timeS,
      simDt,
      camPos,
      this.#cameraRig.mode === 'deckGun' ? this.deckGunMagnification : this.opticMagnification,
    );
    this.#navigationGizmos.update(pose, current.submarine, timeS);
    this.#underwaterParticles.update(
      camPos,
      blend.water,
      cameraDepthM,
      depthLight.scalar,
      current.submarine.seabedContact,
      simDt,
      opticsCfg.particleDensity,
    );

    // 6. Update naval artillery, active torpedoes, underwater launch FX and impact VFX.
    this.#fleet.updateArtillery(current.artillery, timeS);
    this.#artillery.setObserver(
      this.#cameraRig.mode === 'deckGun' ? this.deckGunMagnification : this.opticMagnification,
      this.#cameraRig.mode === 'deckGun',
    );
    this.#artillery.update(
      current.artilleryEvents,
      current.shells,
      timeS,
      simDt,
      camPos,
      this.#resolveMuzzle,
      current.ballisticShells,
      alpha,
      this.#onShipShellHit,
      this.#onSubmarineShellHit,
      this.#onSubmarineNearMiss,
    );
    const deckKick = this.#artillery.consumeDeckGunKick();
    if (deckKick > 0 && !current.paused) {
      this.#cameraRig.deckGun?.addRecoilKick(deckKick);
    }
    this.#torpedoes.update(
      previous.torpedoes,
      current.torpedoes,
      current.impacts,
      alpha,
      timeS,
      simDt,
      this.#submarine,
      this.#fleet,
      this.#tubes.tubes,
      undefined,
      undefined,
      depthLight.scalar,
    );

    // Collect synchronized per-tube audio events anchored to each tube's world muzzle.
    let movingCount = 0;
    const tubeStates = this.#tubes.tubes;
    for (let i = 0; i < tubeStates.length; i++) {
      const st = tubeStates[i]!.state;
      if (st === 'OPENING' || st === 'CLOSING') movingCount++;
    }
    const concurrent = Math.max(1, movingCount);
    this.#tubes.drainEvents((ev) => {
      const idx = this.#tubeAudioEventCount;
      if (idx >= 32) return;
      this.#submarine.getTorpedoMuzzleWorldPosition(ev.tube, this.#muzzlePos);
      let slot = this.#tubeAudioEvents[idx];
      if (!slot) {
        slot = {
          kind: ev.kind,
          tube: ev.tube,
          x: this.#muzzlePos.x,
          y: this.#muzzlePos.y,
          z: this.#muzzlePos.z,
          concurrentMoving: concurrent,
        };
        this.#tubeAudioEvents[idx] = slot;
      } else {
        slot.kind = ev.kind;
        slot.tube = ev.tube;
        slot.x = this.#muzzlePos.x;
        slot.y = this.#muzzlePos.y;
        slot.z = this.#muzzlePos.z;
        slot.concurrentMoving = concurrent;
      }
      this.#tubeAudioEventCount = idx + 1;
    });

    const sky = current.aviation;
    if (sky) {
      this.#aircraft.update(
        previous.aviation?.flights ?? sky.flights,
        sky.flights,
        alpha,
        timeS,
        camPos,
        getQualityProfile(this.#quality).lodDistanceScale,
        this.#cameraRig.mode === 'deckGun' ? this.deckGunMagnification : this.opticMagnification,
        this.#naval,
      );
      if (sky.crashes.length && sky.crashes[sky.crashes.length - 1]!.timeS > this.#lastCrashS) {
        const last = this.#lastCrashS;
        this.#lastCrashS = current.timeS;
        for (const crash of sky.crashes)
          if (crash.timeS > last)
            this.#naval.spawnExplosion({
              x: crash.x,
              z: crash.z,
              depthM: 0,
              outX: 0,
              outZ: 1,
              hullY: 1,
              scale: 0.75,
              seed: current.tick,
              debris: 1,
              oily: true,
            });
      }
    }
    this.#depthCharges.update(
      previous.depthCharges,
      current.depthCharges,
      alpha,
      timeS,
      simDt,
      depthLight.scalar,
      camPos,
    );

    // Depth-charge launches, water entries and underwater detonations drive K-gun puffs,
    // water-entry ripples, volumetric blast VFX, turbidity, distortion and hull shock.
    const dcEvents = current.depthChargeEvents;
    if (dcEvents && dcEvents.length > 0) {
      if (!this.#primedDepthCharges) {
        this.#primedDepthCharges = true;
        const last = dcEvents[dcEvents.length - 1];
        if (last) this.#lastDepthChargeEventId = last.id;
      } else {
        for (let i = 0; i < dcEvents.length; i++) {
          const ev = dcEvents[i];
          if (!ev || ev.id <= this.#lastDepthChargeEventId) continue;
          this.#lastDepthChargeEventId = ev.id;
          if (ev.kind === 'drop') {
            if (ev.launchMode === 'throwerPort' || ev.launchMode === 'throwerStarboard') {
              const seaY = sampleWaveHeight(
                ev.positionM.x,
                ev.positionM.z,
                timeS,
                DEFAULT_WAVE_COMPONENTS,
              );
              this.#naval.spawnKgunPuff(
                ev.positionM.x,
                seaY + Math.max(1.2, -ev.depthM),
                ev.positionM.z,
              );
            }
          } else if (ev.kind === 'waterEntry') {
            this.#naval.spawnDepthChargeWaterEntry(
              ev.positionM.x,
              ev.positionM.z,
              ev.launchMode === 'sternRail' ? 0.58 : 0.82,
              ev.chargeId * 73 + 11,
            );
          } else if (ev.kind === 'detonation') {
            const scale = Math.min(2.0, Math.max(0.45, (ev.intensity ?? 1) * 0.98));
            this.#naval.spawnUnderwaterExplosion({
              x: ev.positionM.x,
              depthM: ev.depthM,
              z: ev.positionM.z,
              scale,
              seed: ev.chargeId * 131 + 17,
            });
            this.#recordUnderwaterBlastVolume(ev.positionM.x, -ev.depthM, ev.positionM.z, scale);
            const dx = ev.positionM.x - pose.x;
            const dz = ev.positionM.z - pose.z;
            const dy = ev.depthM - pose.depthM;
            const dist3D = Math.hypot(dx, dz, dy);
            const physAtten =
              ev.physicalImpulse !== undefined
                ? ev.physicalImpulse
                : dist3D < 96
                  ? Math.pow(1 - dist3D / 96, 1.45) * Math.sqrt(scale)
                  : 0;
            if (physAtten > 0.02) {
              const dcImpulse = IMPACT_PROFILES['underwater-explosion'].hullImpulse * physAtten;
              this.#submarine.applyImpactImpulse(dcImpulse, dx * 0.15, -dy * 0.25, dz * 0.15, true);
              this.#cameraRig.addSubmarineBlastShock(Math.min(1.2, physAtten * 1.15));
              if (physAtten > 0.06) {
                this.#naval.spawnHullBlastTurbulence(
                  pose.x,
                  this.#submarine.mesh.position.y,
                  pose.z,
                  pose.headingRad,
                  physAtten,
                );
              }
              this.#impactShockLevel = Math.min(
                1,
                Math.max(this.#impactShockLevel, dcImpulse * 1.05),
              );
            } else if ((ev.audiovisualIntensity ?? 0) > 0.08) {
              // Audible distant detonation: subtle non-damaging vibration feel.
              const mild = (ev.audiovisualIntensity ?? 0) * 0.18;
              this.#impactShockLevel = Math.min(1, Math.max(this.#impactShockLevel, mild));
            }
          }
        }
      }
    } else if (!this.#primedDepthCharges) {
      this.#primedDepthCharges = true;
    }
    this.#collisionFeedback.update(
      current.collisionEvents,
      this.#naval,
      camPos.x,
      camPos.y,
      camPos.z,
      this.#onHullContact,
    );

    if (this.#impactShockLevel > 0 && simDt > 0) {
      this.#impactShockLevel *= Math.exp(-simDt * 2.4);
      if (this.#impactShockLevel < 0.005) this.#impactShockLevel = 0;
    }

    this.scene.activeCamera?.getDirectionToRef(FORWARD, this.#forward);

    // Explosions, splashes, smoke, fire, bubbles and foam for everything updated above.
    this.#naval.update(
      timeS,
      simDt,
      camPos,
      this.#forward,
      Math.max(this.opticMagnification, this.deckGunMagnification),
      this.#cameraRig.isUnderwater(surfaceAtCam),
    );
    const navalShock = this.#naval.consumeShockImpulse();
    const implosionShock = this.#implosionFx.consumeShockImpulse();
    const artilleryShock = this.#artillery.consumeShockImpulse();
    const shock = navalShock + implosionShock + artilleryShock;
    if (shock > 0.01 && !current.paused) {
      const shakeProfile =
        artilleryShock >= navalShock && artilleryShock > 0.05
          ? 'impact'
          : this.#naval.pendingShockProfile;
      this.#cameraRig.addBlastShake(shock, shakeProfile);
    }

    const listener = this.#listener;
    listener.x = camPos.x;
    listener.y = camPos.y;
    listener.z = camPos.z;
    listener.forwardX = this.#forward.x;
    listener.forwardY = this.#forward.y;
    listener.forwardZ = this.#forward.z;

    this.scene.render(false);
    this.#engine.endFrame();
    this.#updateSubmarineProjection(pose.depthM);
  }

  /** Records one world-anchored underwater blast volume for localized turbidity & refraction. */
  #recordUnderwaterBlastVolume(x: number, y: number, z: number, scale: number): void {
    const slot = this.#uwBlastVolumes[this.#uwBlastCursor % this.#uwBlastVolumes.length];
    this.#uwBlastCursor++;
    if (!slot) return;
    const sqrtS = Math.sqrt(Math.max(0.4, scale));
    slot.active = true;
    slot.x = x;
    slot.y = y;
    slot.z = z;
    slot.radiusM = 58 * sqrtS;
    slot.intensity = Math.min(1.4, Math.max(0.4, scale));
    slot.ageS = 0;
    slot.lifeS = 9.5 * sqrtS;
  }

  /**
   * Evaluates localized underwater visibility loss (turbidity) and projects the strongest active
   * shockwave's 3D world position to screen UV (zero per-frame allocations).
   */
  #updateUnderwaterBlastVolumes(simDtS: number, camPos: Vector3, waterBlend: number): void {
    let maxTurb = 0;
    let maxDistort = 0;
    let bestShockX = 0;
    let bestShockY = 0;
    let bestShockZ = 0;
    let hasShock = false;

    for (let i = 0; i < this.#uwBlastVolumes.length; i++) {
      const vol = this.#uwBlastVolumes[i];
      if (!vol?.active) continue;
      if (simDtS > 0) vol.ageS += simDtS;
      if (vol.ageS >= vol.lifeS) {
        vol.active = false;
        continue;
      }
      if (waterBlend <= 0.12) continue;

      // Buoyant cloud rises gently in world space while expanding its localized turbidity radius.
      const progress = vol.ageS / vol.lifeS;
      const cloudY = Math.min(-0.5, vol.y + vol.ageS * 1.15);
      const effectiveRadius = vol.radiusM * (0.55 + 0.75 * Math.min(1, vol.ageS / 2.2));
      const dist = Math.hypot(vol.x - camPos.x, cloudY - camPos.y, vol.z - camPos.z);

      if (dist < effectiveRadius) {
        const prox = 1 - dist / effectiveRadius;
        const lifeEnv = Math.min(1, vol.ageS / 0.18) * Math.pow(1 - progress, 1.35);
        const turb = Math.min(1, prox * prox * lifeEnv * vol.intensity * waterBlend * 1.15);
        if (turb > maxTurb) maxTurb = turb;
      }

      // Brief localized acoustic pressure-wave distortion ring (decays over ~1.1 s).
      if (vol.ageS < 1.25 && dist < 145) {
        const distFall = Math.pow(1 - dist / 145, 1.35);
        const shockEnv = Math.exp(-vol.ageS * 3.1) * distFall * vol.intensity * waterBlend;
        if (shockEnv > maxDistort) {
          maxDistort = shockEnv;
          bestShockX = vol.x;
          bestShockY = vol.y;
          bestShockZ = vol.z;
          hasShock = true;
        }
      }
    }

    this.#uwBlastTurbidity = maxTurb;
    this.#uwBlastDistortion = Math.min(1, maxDistort);

    if (hasShock && this.scene.activeCamera) {
      const m = this.scene.getTransformMatrix().m;
      const clipX =
        bestShockX * (m[0] ?? 0) +
        bestShockY * (m[4] ?? 0) +
        bestShockZ * (m[8] ?? 0) +
        (m[12] ?? 0);
      const clipY =
        bestShockX * (m[1] ?? 0) +
        bestShockY * (m[5] ?? 0) +
        bestShockZ * (m[9] ?? 0) +
        (m[13] ?? 0);
      const clipW =
        bestShockX * (m[3] ?? 0) +
        bestShockY * (m[7] ?? 0) +
        bestShockZ * (m[11] ?? 0) +
        (m[15] ?? 0);
      if (clipW > 0.25 && Number.isFinite(clipX) && Number.isFinite(clipY)) {
        this.#uwBlastScreenU = Math.min(1.2, Math.max(-0.2, (clipX / clipW) * 0.5 + 0.5));
        this.#uwBlastScreenV = Math.min(1.2, Math.max(-0.2, (clipY / clipW) * 0.5 + 0.5));
      } else {
        this.#uwBlastScreenU = 0.5;
        this.#uwBlastScreenV = 0.5;
      }
    } else {
      this.#uwBlastScreenU = 0.5;
      this.#uwBlastScreenV = 0.5;
    }
  }

  /** Projects the submarine's 3D world center through the active camera (allocation-free). */
  #updateSubmarineProjection(depthM: number): void {
    const proj = this.#submarineProjection;
    proj.depthM = depthM;
    const cam = this.scene.activeCamera;
    if (!cam) {
      proj.valid = false;
      proj.inFront = false;
      return;
    }
    const center = this.#submarine.getCenterWorldPosition(this.#subCenter);
    const m = this.scene.getTransformMatrix().m;
    const x = center.x;
    const y = center.y;
    const z = center.z;
    const clipX = x * (m[0] ?? 0) + y * (m[4] ?? 0) + z * (m[8] ?? 0) + (m[12] ?? 0);
    const clipY = x * (m[1] ?? 0) + y * (m[5] ?? 0) + z * (m[9] ?? 0) + (m[13] ?? 0);
    const clipW = x * (m[3] ?? 0) + y * (m[7] ?? 0) + z * (m[11] ?? 0) + (m[15] ?? 0);
    if (!Number.isFinite(clipX) || !Number.isFinite(clipY) || !Number.isFinite(clipW)) {
      proj.valid = false;
      proj.inFront = false;
      return;
    }
    proj.valid = true;
    proj.clipX = clipX;
    proj.clipY = clipY;
    if (clipW > 1e-4) {
      proj.inFront = true;
      proj.ndcX = clipX / clipW;
      proj.ndcY = clipY / clipW;
    } else {
      proj.inFront = false;
      proj.ndcX = 0;
      proj.ndcY = 0;
    }
  }

  getStats(): RenderStats {
    const engine = this.#engine;
    return {
      fps: engine.getFps(),
      activeMeshes: this.scene.getActiveMeshes().length,
      totalVertices: this.scene.getTotalVertices(),
      renderWidth: engine.getRenderWidth(),
      renderHeight: engine.getRenderHeight(),
      hardwareScaling: engine.getHardwareScalingLevel(),
      navalParticles: this.#naval.activeParticles,
      navalExplosions: this.#naval.activeExplosions,
    };
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#cameraCollisionDebugHook = null;
    this.#colliderSync.dispose();
    this.#implosionFx.dispose();
    this.#cameraWetnessPass.dispose();
    this.#underwaterPass.dispose();
    this.#underwaterParticles.dispose();
    this.#diveEffects.dispose();
    this.#dieselExhaust.dispose();
    this.#navigationGizmos.dispose();
    this.#torpedoes.dispose();
    this.#fleet.dispose();
    this.#depthCharges.dispose();
    this.#aircraft.dispose();
    this.#artillery.dispose();
    this.#naval.dispose();
    this.#seabed.dispose();
    this.#ocean.dispose();
    this.#wake.dispose();
    this.#submarineDamageFx.dispose();
    this.#submarine.dispose();
    this.#environment.dispose();
    this.#periscopeOptics.dispose();
    this.#cameraRig.dispose();
    this.scene.dispose();
  }
}
