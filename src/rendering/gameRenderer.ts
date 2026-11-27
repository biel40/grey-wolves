import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../core/lifecycle.ts';
import {
  DEFAULT_GRAPHICS_QUALITY,
  DEFAULT_LIGHTING_PRESET,
  type GraphicsQuality,
  type LightingPreset,
} from '../core/visualSettings.ts';
import type { SimulationSnapshot } from '../simulation/types.ts';
import { CameraRig, type CameraMode } from './cameraRig.ts';
import { createPose, interpolatePose } from './coordinates.ts';
import { Environment } from './environment.ts';
import { getLightingConfig } from './lighting.ts';
import { Ocean } from './ocean.ts';
import { getQualityProfile } from './quality.ts';
import { Uboat } from './uboat/uboat.ts';
import { SurfaceWake } from './wake.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight } from './waves.ts';

export interface GameRendererOptions {
  readonly fixedDtS: number;
  readonly attachCameraControls: boolean;
  readonly quality?: GraphicsQuality;
  readonly lighting?: LightingPreset;
}

export interface RenderStats {
  readonly fps: number;
  readonly activeMeshes: number;
  readonly totalVertices: number;
  readonly renderWidth: number;
  readonly renderHeight: number;
  readonly hardwareScaling: number;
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
  readonly #cameraRig: CameraRig;
  readonly #pose = createPose();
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
    this.#cameraRig = new CameraRig(scene, this.#submarine.mesh, {
      attachControls: options.attachCameraControls,
    });
    this.#environment = new Environment(scene, this.#cameraRig.camera.maxZ * 0.8, lighting);
  }

  get cameraMode(): CameraMode {
    return this.#cameraRig.mode;
  }

  get quality(): GraphicsQuality {
    return this.#quality;
  }

  get lighting(): LightingPreset {
    return this.#lighting;
  }

  cycleCamera(): CameraMode {
    return this.#cameraRig.cycleMode();
  }

  setQuality(quality: GraphicsQuality): void {
    if (this.#disposed || this.#quality === quality) return;
    this.#quality = quality;
    const profile = getQualityProfile(quality);
    this.#submarine.setQuality(profile, this.#isHeadless);
    this.#ocean.setQuality(profile);
    this.#wake.setQuality(profile);
  }

  setLighting(preset: LightingPreset): void {
    if (this.#disposed || this.#lighting === preset) return;
    this.#lighting = preset;
    const lighting = getLightingConfig(preset);
    this.#environment.applyLighting(lighting);
    this.#ocean.applyLighting(lighting);
    this.#submarine.applyLighting(lighting);
    this.#wake.applyLighting(lighting);
  }

  /** Renders one frame interpolated between two consecutive snapshots. */
  render(
    previous: SimulationSnapshot,
    current: SimulationSnapshot,
    alpha: number,
    frameDtS: number,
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
    const simDt = current.paused ? 0 : frameDtS;
    const camPos = this.#cameraRig.camera.position;

    this.#submarine.update(pose, timeS, simDt, camPos);
    this.#cameraRig.update(pose.headingRad, frameDtS);
    this.#ocean.update(pose.x, pose.z, timeS, camPos);
    this.#wake.update(pose, this.#submarine.surfaceFactor, timeS, simDt);

    const surfaceAtCam = sampleWaveHeight(camPos.x, camPos.z, timeS, DEFAULT_WAVE_COMPONENTS);
    const underwater = this.#cameraRig.isUnderwater(surfaceAtCam);
    this.#environment.setUnderwater(underwater);
    this.#ocean.setUnderwater(underwater);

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
    };
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#submarine.dispose();
    this.#environment.dispose();
    this.#cameraRig.camera.detachControl();
    this.scene.dispose();
  }
}
