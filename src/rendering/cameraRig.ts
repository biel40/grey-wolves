import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import type { ActionSource } from '../core/input/actions.ts';
import { DeckGunCamera } from './deckGunCamera.ts';
import {
  DEFAULT_FREE_ROAM_CONFIG,
  FreeRoamCameraController,
  type FreeRoamConfig,
} from './freeRoamCamera.ts';
import { StationCamera, type StationView } from './stationCamera.ts';
import type { Uboat } from './uboat/uboat.ts';

/** External follow camera modes tethered to the submarine. */
export const FOLLOW_CAMERA_MODES = ['orbit', 'chase'] as const;
export type FollowCameraMode = (typeof FOLLOW_CAMERA_MODES)[number];

/** All available camera modes, including independent 3D Free Roam and Deck Gun gunner views. */
export const CAMERA_MODES = [
  'orbit',
  'chase',
  'freeRoam',
  'bridge',
  'periscope',
  'deckGun',
] as const;
export type CameraMode = (typeof CAMERA_MODES)[number];

export interface CameraRigOptions {
  /** Attach pointer/wheel controls to the engine's input element. */
  readonly attachControls: boolean;
  readonly freeRoamConfig?: FreeRoamConfig;
  /** Playable U-boat view (enables the articulated 8.8 cm Deck Gun station camera). */
  readonly uboat?: Uboat;
}

export type CameraShakeProfile = 'blast' | 'impact' | 'underwater';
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
  /** Bridge watch and attack-periscope optics. */
  readonly station: StationCamera;
  /** 8.8 cm SK C/35 Deck Gun gunner and optical sight camera (present when Uboat is wired). */
  readonly deckGun: DeckGunCamera | null;
  readonly #scene: Scene;
  readonly #attachControls: boolean;
  readonly #savedTarget = new Vector3();
  #mode: CameraMode = 'orbit';
  #previousFollowMode: FollowCameraMode = 'orbit';
  #shakeAmp = 0;
  #shakeTimeS = 0;
  #shakeProfile: CameraShakeProfile = 'blast';
  #stressVib = 0;
  #stressTimeS = 0;
  #shakeMode: CameraMode | null = null;
  #shakeX = 0;
  #shakeY = 0;
  /** Accessibility motion multiplier in [0, 1] (0.25 when reduced camera motion is enabled). */
  #motionScale = 1;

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
    camera.minZ = 0.25;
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
    this.station = new StationCamera(scene, target, options.attachControls);
    this.deckGun = options.uboat
      ? new DeckGunCamera(scene, options.uboat, options.attachControls)
      : null;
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

  /** True while the bridge, periscope or deck gun view is active. */
  get isStationView(): boolean {
    return this.#mode === 'bridge' || this.#mode === 'periscope' || this.#mode === 'deckGun';
  }

  /** World position of whichever camera is currently active. */
  get activePosition(): Vector3 {
    if (this.#mode === 'freeRoam') return this.freeRoam.camera.position;
    if (this.#mode === 'deckGun' && this.deckGun) return this.deckGun.camera.position;
    if (this.#mode === 'bridge' || this.#mode === 'periscope') return this.station.camera.position;
    return this.camera.position;
  }

  setMode(mode: CameraMode): void {
    if (mode === this.#mode) return;
    this.#clearShakeOffset();
    if (mode === 'freeRoam') {
      if (this.isStationView) this.#exitStation();
      this.#enterFreeRoam();
      return;
    }
    if (mode === 'deckGun') {
      if (!this.deckGun) return;
      this.#enterDeckGun();
      return;
    }
    if (mode === 'bridge' || mode === 'periscope') {
      this.#enterStation(mode);
      return;
    }
    this.#previousFollowMode = mode;
    if (this.#mode === 'freeRoam') {
      this.#exitFreeRoam();
    } else if (this.isStationView) {
      this.#exitStation();
    } else {
      this.#mode = mode;
    }
  }

  /** Returns to the last external follow mode (orbit or chase). */
  returnToFollow(): void {
    this.setMode(this.#previousFollowMode);
  }

  /** Press C: toggles between the current external camera mode and Free Roam. */
  toggleFreeRoam(): CameraMode {
    if (this.#mode === 'freeRoam') {
      this.#exitFreeRoam();
    } else {
      if (this.isStationView) this.#exitStation();
      this.#enterFreeRoam();
    }
    return this.#mode;
  }

  /**
   * Switches to Free Roam looking from `eye` at `target` (dev inspection presets).
   * Returns true when Free Roam was entered by this call.
   */
  inspectFrom(eye: Vector3, target: Vector3): boolean {
    this.#clearShakeOffset();
    const entered = this.#mode !== 'freeRoam';
    if (this.isStationView) this.#exitStation();
    if (entered) this.#enterFreeRoam(false);
    this.freeRoam.activateFrom(eye, target, false);
    return entered;
  }

  /** Press V: switches between orbit and chase external follow modes. */
  cycleMode(): CameraMode {
    const nextFollow: FollowCameraMode = this.#previousFollowMode === 'orbit' ? 'chase' : 'orbit';
    this.#previousFollowMode = nextFollow;
    if (this.#mode === 'orbit' || this.#mode === 'chase') {
      this.#mode = nextFollow;
    }
    return this.#mode;
  }

  setPaused(paused: boolean): void {
    this.freeRoam.setPaused(paused);
  }

  /** Sets accessibility motion multiplier in [0, 1] applied to blast shake and stress vibration. */
  setMotionScale(scale: number): void {
    this.#motionScale = Math.min(1, Math.max(0, Number.isFinite(scale) ? scale : 1));
  }

  get motionScale(): number {
    return this.#motionScale;
  }

  /** Adds a damped cinematic shockwave camera shake from a shell impact, torpedo or depth charge. */
  addBlastShake(intensity: number, profile: CameraShakeProfile = 'blast'): void {
    if (!(intensity > 0)) return;
    this.#shakeAmp = Math.min(1.5, this.#shakeAmp * 0.45 + intensity);
    this.#shakeTimeS = 0;
    this.#shakeProfile = profile;
  }

  /** Sets subtle continuous structural stress vibration in [0, 1] (warning / dangerous / critical depth). */
  setStressVibration(intensity: number): void {
    this.#stressVib = Math.min(1, Math.max(0, intensity));
  }

  /** Switches cleanly to an external cinematic framing around the submarine (e.g. implosion). */
  frameExternalCinematic(): void {
    this.#clearShakeOffset();
    if (this.#mode === 'freeRoam') {
      this.#exitFreeRoam();
    } else if (this.isStationView) {
      this.#exitStation();
    }
    this.#mode = 'orbit';
    this.#previousFollowMode = 'orbit';
    this.camera.radius = Math.min(72, Math.max(42, this.camera.radius));
    this.camera.beta = 1.48;
  }

  /** Per-frame update. Allocation-free. */
  update(
    headingRad: number,
    frameDtS: number,
    input?: ActionSource,
    paused = false,
    periscopeExtension = 0,
  ): void {
    this.#clearShakeOffset();
    if (this.#mode === 'freeRoam') {
      this.freeRoam.update(input, frameDtS, paused);
    } else if (this.#mode === 'deckGun' && this.deckGun) {
      this.deckGun.update(frameDtS, input, paused);
    } else if (this.#mode === 'bridge' || this.#mode === 'periscope') {
      this.station.update(headingRad, periscopeExtension, frameDtS, input, paused);
    } else if (this.#mode === 'chase' && frameDtS > 0 && !paused) {
      // ArcRotate places the camera at (cos a, sin a) on the XZ plane around the target;
      // astern of a boat heading h is (-sin h, -cos h).
      const desiredAlpha = Math.atan2(-Math.cos(headingRad), -Math.sin(headingRad));
      const delta = wrapPi(desiredAlpha - this.camera.alpha);
      this.camera.alpha += delta * (1 - Math.exp(-frameDtS * CHASE_EASE_PER_S));
    }
    this.#applyShakeOffset(paused ? 0 : frameDtS);
  }

  /** True when the active camera eye is below the local sea surface. */
  isUnderwater(surfaceHeightM = 0): boolean {
    return this.activePosition.y < surfaceHeightM;
  }

  dispose(): void {
    this.deckGun?.dispose();
    this.station.dispose();
    this.freeRoam.dispose();
    this.camera.detachControl();
  }

  #enterFreeRoam(lockPointer = true): void {
    if (this.#mode === 'orbit' || this.#mode === 'chase') {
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

  #enterStation(view: StationView): void {
    if (this.#mode === 'freeRoam') {
      this.freeRoam.deactivate();
    } else if (this.#mode === 'deckGun') {
      this.deckGun?.deactivate();
    } else if (this.#mode === 'orbit' || this.#mode === 'chase') {
      this.#previousFollowMode = this.#mode;
      this.camera.detachControl();
    }
    this.#mode = view;
    this.station.activate(view);
    this.#scene.activeCamera = this.station.camera;
  }

  #enterDeckGun(): void {
    if (!this.deckGun) return;
    if (this.#mode === 'freeRoam') {
      this.freeRoam.deactivate();
    } else if (this.#mode === 'bridge' || this.#mode === 'periscope') {
      this.station.deactivate();
    } else if (this.#mode === 'orbit' || this.#mode === 'chase') {
      this.#previousFollowMode = this.#mode;
      this.camera.detachControl();
    }
    this.#mode = 'deckGun';
    this.deckGun.activate();
    this.#scene.activeCamera = this.deckGun.camera;
  }

  #exitStation(): void {
    if (this.#mode === 'deckGun') this.deckGun?.deactivate();
    else this.station.deactivate();
    this.#mode = this.#previousFollowMode;
    this.#scene.activeCamera = this.camera;
    if (this.#attachControls) this.camera.attachControl();
  }

  #exitFreeRoam(): void {
    this.#clearShakeOffset();
    this.freeRoam.deactivate();
    this.#mode = this.#previousFollowMode;
    this.#scene.activeCamera = this.camera;
    if (this.#attachControls) this.camera.attachControl();
  }

  #clearShakeOffset(): void {
    if (this.#shakeMode === null || (this.#shakeX === 0 && this.#shakeY === 0)) return;
    if (this.#shakeMode === 'freeRoam') {
      this.freeRoam.camera.rotation.x -= this.#shakeX;
      this.freeRoam.camera.rotation.y -= this.#shakeY;
    } else if (this.#shakeMode === 'deckGun' && this.deckGun) {
      this.deckGun.camera.rotation.x -= this.#shakeX;
      this.deckGun.camera.rotation.y -= this.#shakeY;
    } else if (this.#shakeMode === 'bridge' || this.#shakeMode === 'periscope') {
      this.station.camera.rotation.x -= this.#shakeX;
      this.station.camera.rotation.y -= this.#shakeY;
    } else {
      this.camera.beta -= this.#shakeX;
      this.camera.alpha -= this.#shakeY;
    }
    this.#shakeX = 0;
    this.#shakeY = 0;
    this.#shakeMode = null;
  }

  #applyShakeOffset(dtS: number): void {
    let dx = 0;
    let dy = 0;
    const stepDt = Math.max(0, dtS);

    if (this.#shakeAmp > 0) {
      this.#shakeTimeS += stepDt;
      const decayS =
        this.#shakeProfile === 'impact' ? 0.34 : this.#shakeProfile === 'underwater' ? 0.62 : 0.48;
      const env = this.#shakeAmp * Math.exp(-this.#shakeTimeS / decayS);
      if (env < 0.002) {
        this.#shakeAmp = 0;
      } else {
        const t = this.#shakeTimeS;
        const fScale =
          this.#shakeProfile === 'impact' ? 1.38 : this.#shakeProfile === 'underwater' ? 0.72 : 1;
        const scale = (this.isStationView ? 0.0085 : 0.0155) * this.#motionScale;
        dx += env * scale * (Math.sin(t * 31 * fScale) + 0.55 * Math.sin(t * 53 * fScale + 1.2));
        dy +=
          env *
          scale *
          0.85 *
          (Math.sin(t * 24 * fScale + 0.7) + 0.5 * Math.sin(t * 47 * fScale + 2.1));
      }
    }

    if (this.#stressVib > 0.01) {
      this.#stressTimeS += stepDt;
      const st = this.#stressTimeS;
      // Restrained metallic hull shudder (subtle in warning, firm in critical, never arcade).
      const amp =
        this.#stressVib *
        this.#stressVib *
        (this.isStationView ? 0.0022 : 0.0036) *
        this.#motionScale;
      const pulse = 0.65 + 0.35 * Math.sin(st * 4.3);
      dx += amp * pulse * (Math.sin(st * 37) + 0.45 * Math.sin(st * 61 + 0.9));
      dy += amp * pulse * 0.8 * (Math.sin(st * 29 + 1.4) + 0.4 * Math.sin(st * 53 + 2.3));
    }

    if (dx === 0 && dy === 0) return;

    if (this.#mode === 'freeRoam') {
      this.freeRoam.camera.rotation.x += dx;
      this.freeRoam.camera.rotation.y += dy;
    } else if (this.#mode === 'deckGun' && this.deckGun) {
      this.deckGun.camera.rotation.x += dx;
      this.deckGun.camera.rotation.y += dy;
    } else if (this.#mode === 'bridge' || this.#mode === 'periscope') {
      this.station.camera.rotation.x += dx;
      this.station.camera.rotation.y += dy;
    } else {
      this.camera.beta += dx;
      this.camera.alpha += dy;
    }
    this.#shakeX = dx;
    this.#shakeY = dy;
    this.#shakeMode = this.#mode;
  }
}

function wrapPi(angle: number): number {
  let a = angle % TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  else if (a <= -Math.PI) a += TWO_PI;
  return a;
}
