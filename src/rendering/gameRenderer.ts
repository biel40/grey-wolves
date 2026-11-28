import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';
import type { ActionSource } from '../core/input/actions.ts';
import type { Disposable } from '../core/lifecycle.ts';
import {
  DEFAULT_GRAPHICS_QUALITY,
  DEFAULT_LIGHTING_PRESET,
  type GraphicsQuality,
  type LightingPreset,
} from '../core/visualSettings.ts';
import type { SimulationSnapshot, TorpedoDoorState } from '../simulation/types.ts';
import { CameraRig, type CameraMode } from './cameraRig.ts';
import { createPose, interpolatePose } from './coordinates.ts';
import { Environment } from './environment.ts';
import { getLightingConfig } from './lighting.ts';
import {
  NavalEffects,
  type NavalAmbience,
  type NavalSoundKind,
  type NavalSoundSink,
} from './naval/navalEffects.ts';
import { NavalSandbox } from './naval/navalSandbox.ts';
import type { SinkingPhase } from './naval/sinkingController.ts';
import { Ocean } from './ocean.ts';
import { getQualityProfile } from './quality.ts';
import { NavalFleetRenderer } from './ships/fleetRenderer.ts';
import { TorpedoRenderer } from './torpedoRenderer.ts';
import { Uboat } from './uboat/uboat.ts';
import { DiveEffects } from './diveEffects.ts';
import {
  computeUnderwaterBlend,
  DEFAULT_DIVE_VISUAL_CONFIG,
  type UnderwaterBlend,
} from './diveVisuals.ts';
import { SurfaceWake } from './wake.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight } from './waves.ts';

const FORWARD = new Vector3(0, 0, 1);

export interface GameRendererOptions {
  readonly fixedDtS: number;
  readonly attachCameraControls: boolean;
  readonly quality?: GraphicsQuality;
  readonly lighting?: LightingPreset;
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
  readonly #submarine: Uboat;
  readonly #wake: SurfaceWake;
  readonly #diveEffects: DiveEffects;
  readonly #waterBlend: UnderwaterBlend = { water: 0, light: 1 };
  readonly #naval: NavalEffects;
  readonly #fleet: NavalFleetRenderer;
  readonly #torpedoes: TorpedoRenderer;
  readonly #cameraRig: CameraRig;
  readonly #pose = createPose();
  readonly #listener: ListenerPose = { x: 0, y: 0, z: 0, forwardX: 0, forwardY: 0, forwardZ: 1 };
  readonly #forward = new Vector3();
  readonly #bowPos = new Vector3();
  readonly #subSounds: Array<{
    kind: NavalSoundKind;
    x: number;
    y: number;
    z: number;
    intensity: number;
  }> = [];
  #subSoundCount = 0;
  #lastDoorState: TorpedoDoorState | null = null;
  #sandbox: NavalSandbox | null = null;
  #quality: GraphicsQuality;
  #lighting: LightingPreset;
  #disposed = false;

  constructor(engine: AbstractEngine, options: GameRendererOptions) {
    this.#engine = engine;
    this.#options = options;
    this.#isHeadless = !engine.getRenderingCanvas();
    this.#quality = options.quality ?? DEFAULT_GRAPHICS_QUALITY;
    this.#lighting = options.lighting ?? DEFAULT_LIGHTING_PRESET;

    const profile = getQualityProfile(this.#quality);
    const lighting = getLightingConfig(this.#lighting);

    const scene = new Scene(engine);
    scene.skipPointerMovePicking = true;
    scene.skipPointerDownPicking = true;
    scene.skipPointerUpPicking = true;
    this.scene = scene;

    this.#ocean = new Ocean(scene, profile, lighting);
    this.#submarine = new Uboat(scene, profile, lighting, this.#isHeadless);
    this.#wake = new SurfaceWake(scene, profile, lighting);
    this.#diveEffects = new DiveEffects(scene, this.#submarine.mesh, profile, lighting);
    this.#naval = new NavalEffects(scene, this.#ocean, profile, lighting);
    this.#fleet = new NavalFleetRenderer(scene, profile, lighting, this.#isHeadless, this.#naval);
    this.#torpedoes = new TorpedoRenderer(scene, profile, lighting);
    this.#cameraRig = new CameraRig(scene, this.#submarine.mesh, {
      attachControls: options.attachCameraControls,
    });
    this.#environment = new Environment(scene, this.#cameraRig.camera.maxZ * 0.8, lighting);
  }

  /** Pooled dive effects (diagnostics and tests). */
  get diveEffects(): DiveEffects {
    return this.#diveEffects;
  }

  /** True while the active camera sees the underwater atmosphere. */
  get cameraUnderwater(): boolean {
    return this.#environment.underwater;
  }

  /** Camera eye water blend (0 = air, 1 = underwater), smoothed across the waterline band. */
  get cameraWaterBlend(): number {
    return this.#waterBlend.water;
  }

  /** Active camera position and direction for spatial audio. */
  get listenerPose(): Readonly<ListenerPose> {
    return this.#listener;
  }

  /** Strongest fire and bubble sources for ambience audio. */
  get navalAmbience(): Readonly<NavalAmbience> {
    return this.#naval.ambience;
  }

  /** Live naval explosions (diagnostics and tests). */
  get navalExplosions(): number {
    return this.#naval.activeExplosions;
  }

  /** Sinking presentation phase of a ship (null if unknown). */
  shipPhase(id: string): SinkingPhase | null {
    return this.#fleet.phaseOf(id);
  }

  /** Development-only naval VFX sandbox controls (cosmetic; never touches gameplay). */
  get navalSandbox(): NavalSandbox {
    this.#sandbox ??= new NavalSandbox(this.#fleet, this.#cameraRig);
    return this.#sandbox;
  }

  /** Hands this frame's naval and submarine sound cues (world positions) to `sink`. */
  drainNavalSounds(sink: NavalSoundSink): void {
    this.#naval.drainSounds(sink);
    for (let i = 0; i < this.#subSoundCount; i++) {
      const s = this.#subSounds[i];
      if (s) sink(s.kind, s.x, s.y, s.z, s.intensity);
    }
    this.#subSoundCount = 0;
  }

  readonly #queueSubSound: NavalSoundSink = (kind, x, y, z, intensity) => {
    const idx = this.#subSoundCount;
    if (idx >= 16) return;
    let slot = this.#subSounds[idx];
    if (!slot) {
      slot = { kind, x, y, z, intensity };
      this.#subSounds[idx] = slot;
    } else {
      slot.kind = kind;
      slot.x = x;
      slot.y = y;
      slot.z = z;
      slot.intensity = intensity;
    }
    this.#subSoundCount = idx + 1;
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
    return this.#cameraRig.toggleFreeRoam();
  }

  cycleCamera(): CameraMode {
    return this.#cameraRig.cycleMode();
  }

  /** Selects a camera (follow modes, Free Roam, bridge or periscope view). */
  setCameraMode(mode: CameraMode): void {
    this.#cameraRig.setMode(mode);
  }

  /** Leaves Free Roam or a station view for the last external follow camera. */
  returnToFollowCamera(): void {
    this.#cameraRig.returnToFollow();
  }

  /** Bridge/periscope line of sight relative to the bow, degrees. */
  get opticBearingDeg(): number {
    return this.#cameraRig.station.relativeBearingDeg;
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

  setQuality(quality: GraphicsQuality): void {
    if (this.#disposed || this.#quality === quality) return;
    this.#quality = quality;
    const profile = getQualityProfile(quality);
    this.#submarine.setQuality(profile, this.#isHeadless);
    this.#ocean.setQuality(profile);
    this.#wake.setQuality(profile);
    this.#diveEffects.setQuality(profile);
    this.#naval.setQuality(profile);
    this.#fleet.setQuality(profile);
    this.#torpedoes.setQuality(profile);
  }

  setLighting(preset: LightingPreset): void {
    if (this.#disposed || this.#lighting === preset) return;
    this.#lighting = preset;
    const lighting = getLightingConfig(preset);
    this.#environment.applyLighting(lighting);
    this.#ocean.applyLighting(lighting);
    this.#submarine.applyLighting(lighting);
    this.#wake.applyLighting(lighting);
    this.#diveEffects.applyLighting(lighting);
    this.#naval.applyLighting(lighting);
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

    // 1. Update submarine pose first so follow camera target stays locked without 1-frame lag.
    this.#submarine.update(pose, timeS, simDt, this.#cameraRig.activePosition);
    // 2. Update active camera (Free Roam or Orbit/Chase) before ocean/underwater checks.
    this.#cameraRig.update(
      pose.headingRad,
      frameDtS,
      input,
      current.paused,
      pose.periscopeExtension,
    );
    const camPos = this.#cameraRig.activePosition;

    // 3. Re-centre high-detail ocean mesh on the camera in Free Roam, or on the boat in follow mode.
    const oceanFocusX = this.#cameraRig.isFreeRoam ? camPos.x : pose.x;
    const oceanFocusZ = this.#cameraRig.isFreeRoam ? camPos.z : pose.z;
    this.#ocean.update(oceanFocusX, oceanFocusZ, timeS, camPos);
    this.#wake.update(pose, this.#submarine.surfaceFactor, timeS, simDt);
    this.#diveEffects.update(pose, timeS, simDt);

    // 4. Update naval surface entities, active torpedoes, bubble trails and impact VFX.
    const doorState = current.submarine.torpedoDoorState;
    if (this.#lastDoorState !== null && doorState !== this.#lastDoorState && !current.paused) {
      if (doorState === 'OPENING' || doorState === 'CLOSING') {
        this.#submarine.getBowWorldPosition(this.#bowPos);
        this.#queueSubSound(
          doorState === 'OPENING' ? 'torpedoDoorOpen' : 'torpedoDoorClose',
          this.#bowPos.x,
          this.#bowPos.y,
          this.#bowPos.z,
          1,
        );
      }
    }
    this.#lastDoorState = doorState;

    const doorMoving = doorState === 'OPENING' || doorState === 'CLOSING';
    this.#fleet.update(current.ships, timeS, simDt);
    this.#torpedoes.update(
      previous.torpedoes,
      current.torpedoes,
      current.impacts,
      alpha,
      timeS,
      simDt,
      this.#submarine,
      this.#fleet,
      doorMoving,
      this.#queueSubSound,
    );
    // Explosions, splashes, smoke, fire, bubbles and foam for everything updated above.
    this.#naval.update(timeS, simDt, camPos);

    // 5. Transition surface <-> underwater atmosphere cleanly for whichever camera is active.
    //    Depends only on the camera eye vs. the local wave height, never on the boat's depth.
    const surfaceAtCam = sampleWaveHeight(camPos.x, camPos.z, timeS, DEFAULT_WAVE_COMPONENTS);
    const cameraDepthM = surfaceAtCam - camPos.y;
    const blend = computeUnderwaterBlend(cameraDepthM, this.#waterBlend);
    this.#environment.setAtmosphere(
      blend.water,
      blend.light,
      Math.max(0, cameraDepthM) * DEFAULT_DIVE_VISUAL_CONFIG.underwaterFogPerM,
    );
    this.#ocean.setUnderwater(this.#cameraRig.isUnderwater(surfaceAtCam));

    const listener = this.#listener;
    listener.x = camPos.x;
    listener.y = camPos.y;
    listener.z = camPos.z;
    this.scene.activeCamera?.getDirectionToRef(FORWARD, this.#forward);
    listener.forwardX = this.#forward.x;
    listener.forwardY = this.#forward.y;
    listener.forwardZ = this.#forward.z;

    this.#engine.beginFrame();
    this.scene.render();
    this.#engine.endFrame();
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
    this.#diveEffects.dispose();
    this.#torpedoes.dispose();
    this.#fleet.dispose();
    this.#naval.dispose();
    this.#submarine.dispose();
    this.#environment.dispose();
    this.#cameraRig.dispose();
    this.scene.dispose();
  }
}
