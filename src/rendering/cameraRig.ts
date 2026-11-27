import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';

/**
 * External camera stations available in M1. Both are orbital follow cameras:
 * - orbit: free orbit around the boat (mouse/touch drag, wheel/pinch zoom).
 * - chase: like orbit, but the horizontal angle eases to stay astern of the boat.
 * The periscope station arrives in Milestone 2.
 */
export const CAMERA_MODES = ['orbit', 'chase'] as const;
export type CameraMode = (typeof CAMERA_MODES)[number];

export interface CameraRigOptions {
  /** Attach pointer/wheel controls to the engine's input element. */
  readonly attachControls: boolean;
}

const TWO_PI = Math.PI * 2;
const CHASE_EASE_PER_S = 1.6;

export class CameraRig {
  readonly camera: ArcRotateCamera;
  #mode: CameraMode = 'orbit';

  constructor(scene: Scene, target: TransformNode, options: CameraRigOptions) {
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
  }

  get mode(): CameraMode {
    return this.#mode;
  }

  setMode(mode: CameraMode): void {
    this.#mode = mode;
  }

  cycleMode(): CameraMode {
    const index = CAMERA_MODES.indexOf(this.#mode);
    this.#mode = CAMERA_MODES[(index + 1) % CAMERA_MODES.length] ?? 'orbit';
    return this.#mode;
  }

  /** Per-frame update. Allocation-free. */
  update(headingRad: number, frameDtS: number): void {
    if (this.#mode !== 'chase' || frameDtS <= 0) return;
    // ArcRotate places the camera at (cos a, sin a) on the XZ plane around the target;
    // astern of a boat heading h is (-sin h, -cos h).
    const desiredAlpha = Math.atan2(-Math.cos(headingRad), -Math.sin(headingRad));
    const delta = wrapPi(desiredAlpha - this.camera.alpha);
    this.camera.alpha += delta * (1 - Math.exp(-frameDtS * CHASE_EASE_PER_S));
  }

  /** True when the camera eye is below the local sea surface. */
  isUnderwater(surfaceHeightM = 0): boolean {
    return this.camera.position.y < surfaceHeightM;
  }
}

function wrapPi(angle: number): number {
  let a = angle % TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  else if (a <= -Math.PI) a += TWO_PI;
  return a;
}
