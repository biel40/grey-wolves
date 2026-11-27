import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import type { ActionSource } from '../core/input/actions.ts';
import {
  DEFAULT_FREE_ROAM_CONFIG,
  FreeRoamCameraController,
  type FreeRoamConfig,
} from './freeRoamCamera.ts';

/** External follow camera modes tethered to the submarine. */
export const FOLLOW_CAMERA_MODES = ['orbit', 'chase'] as const;
export type FollowCameraMode = (typeof FOLLOW_CAMERA_MODES)[number];

/** All available camera modes, including independent 3D Free Roam observation. */
export const CAMERA_MODES = ['orbit', 'chase', 'freeRoam'] as const;
export type CameraMode = (typeof CAMERA_MODES)[number];

export interface CameraRigOptions {
  /** Attach pointer/wheel controls to the engine's input element. */
  readonly attachControls: boolean;
  readonly freeRoamConfig?: FreeRoamConfig;
}

const TWO_PI = Math.PI * 2;
const CHASE_EASE_PER_S = 1.6;

/**
 * Coordinates the tethered external submarine camera (orbit / chase) and the
 * independent Free Roam observation camera. Toggling Free Roam preserves and
 * restores the prior external camera mode without abrupt jumps.
 */
export class CameraRig {
  readonly camera: ArcRotateCamera;
  readonly freeRoam: FreeRoamCameraController;
  readonly #scene: Scene;
  readonly #attachControls: boolean;
  readonly #savedTarget = new Vector3();
  #mode: CameraMode = 'orbit';
  #previousFollowMode: FollowCameraMode = 'orbit';

  constructor(scene: Scene, target: TransformNode, options: CameraRigOptions) {
    this.#scene = scene;
    this.#attachControls = options.attachControls;

    const camera = new ArcRotateCamera('externalCamera', 0, 1.28, 86, Vector3.Zero(), scene);
    camera.setTarget(target);
    camera.alpha = -Math.PI / 2 - 0.52;
    camera.beta = 1.28;
    camera.radius = 86;
    camera.lowerRadiusLimit = 14;
    camera.upperRadiusLimit = 650;
    camera.lowerBetaLimit = 0.12;
    camera.upperBetaLimit = Math.PI / 2 + 0.35; // allows peeking below the surface
    camera.minZ = 0.5;
    camera.maxZ = 12000;
    camera.fov = 0.9;
    camera.wheelDeltaPercentage = 0.015;
    camera.pinchDeltaPercentage = 0.004;
    camera.panningSensibility = 0; // the camera stays on the boat
    camera.inertia = 0.85;
    camera.angularSensibilityX = 1500;
    camera.angularSensibilityY = 1500;
    // Keyboard goes through the semantic input layer, not Babylon's camera keys.
    camera.inputs.removeByType('ArcRotateCameraKeyboardMoveInput');
    if (options.attachControls) camera.attachControl();
    scene.activeCamera = camera;
    this.camera = camera;

    this.freeRoam = new FreeRoamCameraController(
      scene,
      options.attachControls,
      options.freeRoamConfig ?? DEFAULT_FREE_ROAM_CONFIG,
    );
  }

  get mode(): CameraMode {
    return this.#mode;
  }

  get isFreeRoam(): boolean {
    return this.#mode === 'freeRoam';
  }

  get freeRoamSpeedMps(): number {
    return this.freeRoam.baseSpeedMps;
  }

  /** World position of whichever camera is currently active. */
  get activePosition(): Vector3 {
    return this.#mode === 'freeRoam' ? this.freeRoam.camera.position : this.camera.position;
  }

  setMode(mode: CameraMode): void {
    if (mode === this.#mode) return;
    if (mode === 'freeRoam') {
      this.#enterFreeRoam();
      return;
    }
    this.#previousFollowMode = mode;
    if (this.#mode === 'freeRoam') {
      this.#exitFreeRoam();
    } else {
      this.#mode = mode;
    }
  }

  /** Press C: toggles between the current external camera mode and Free Roam. */
  toggleFreeRoam(): CameraMode {
    if (this.#mode === 'freeRoam') {
      this.#exitFreeRoam();
    } else {
      this.#enterFreeRoam();
    }
    return this.#mode;
  }

  /**
   * Switches to Free Roam looking from `eye` at `target` (dev inspection presets).
   * Returns true when Free Roam was entered by this call.
   */
  inspectFrom(eye: Vector3, target: Vector3): boolean {
    const entered = this.#mode !== 'freeRoam';
    if (entered) this.#enterFreeRoam(false);
    this.freeRoam.activateFrom(eye, target, false);
    return entered;
  }

  /** Press V: switches between orbit and chase external follow modes. */
  cycleMode(): CameraMode {
    const nextFollow: FollowCameraMode = this.#previousFollowMode === 'orbit' ? 'chase' : 'orbit';
    this.#previousFollowMode = nextFollow;
    if (this.#mode !== 'freeRoam') {
      this.#mode = nextFollow;
    }
    return this.#mode;
  }

  setPaused(paused: boolean): void {
    this.freeRoam.setPaused(paused);
  }

  /** Per-frame update. Allocation-free. */
  update(headingRad: number, frameDtS: number, input?: ActionSource, paused = false): void {
    if (this.#mode === 'freeRoam') {
      this.freeRoam.update(input, frameDtS, paused);
      return;
    }
    if (this.#mode !== 'chase' || frameDtS <= 0 || paused) return;
    // ArcRotate places the camera at (cos a, sin a) on the XZ plane around the target;
    // astern of a boat heading h is (-sin h, -cos h).
    const desiredAlpha = Math.atan2(-Math.cos(headingRad), -Math.sin(headingRad));
    const delta = wrapPi(desiredAlpha - this.camera.alpha);
    this.camera.alpha += delta * (1 - Math.exp(-frameDtS * CHASE_EASE_PER_S));
  }

  /** True when the active camera eye is below the local sea surface. */
  isUnderwater(surfaceHeightM = 0): boolean {
    return this.activePosition.y < surfaceHeightM;
  }

  dispose(): void {
    this.freeRoam.dispose();
    this.camera.detachControl();
  }

  #enterFreeRoam(lockPointer = true): void {
    if (this.#mode !== 'freeRoam') {
      this.#previousFollowMode = this.#mode;
    }
    // Ensure ArcRotateCamera world position is up to date before handoff.
    this.camera.getViewMatrix();
    this.#savedTarget.copyFrom(this.camera.getTarget());
    this.camera.detachControl();
    this.#mode = 'freeRoam';
    this.freeRoam.activateFrom(this.camera.globalPosition, this.#savedTarget, lockPointer);
    this.#scene.activeCamera = this.freeRoam.camera;
  }

  #exitFreeRoam(): void {
    this.freeRoam.deactivate();
    this.#mode = this.#previousFollowMode;
    this.#scene.activeCamera = this.camera;
    if (this.#attachControls) this.camera.attachControl();
  }
}

function wrapPi(angle: number): number {
  let a = angle % TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  else if (a <= -Math.PI) a += TWO_PI;
  return a;
}
