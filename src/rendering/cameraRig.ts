import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import type { ActionSource } from '../core/input/actions.ts';
import { clamp } from '../simulation/math.ts';
import type {
  CameraCollisionSolver,
  DepenetrationResult,
  FreeRoamResolution,
  OrbitResolution,
} from './cameraCollision/solver.ts';
import type { CameraCollisionPolicySpec } from './cameraCollision/types.ts';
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

/**
 * Explicit collision policy per camera mode. Station views intentionally anchored on or
 * inside the conning tower/deck gun (`bridge`, `periscope`, `deckGun`) use `'none'`.
 */
export const CAMERA_COLLISION_POLICIES: Readonly<Record<CameraMode, CameraCollisionPolicySpec>> =
  Object.freeze({
    orbit: Object.freeze({ policy: 'orbit', domain: 'exterior' }),
    chase: Object.freeze({ policy: 'orbit', domain: 'exterior' }),
    freeRoam: Object.freeze({ policy: 'freeRoam', domain: 'exterior' }),
    bridge: Object.freeze({ policy: 'none', domain: 'exterior' }),
    periscope: Object.freeze({ policy: 'none', domain: 'exterior' }),
    deckGun: Object.freeze({ policy: 'none', domain: 'exterior' }),
  });

export interface CameraRigOptions {
  /** Attach pointer/wheel controls to the engine's input element. */
  readonly attachControls: boolean;
  readonly freeRoamConfig?: FreeRoamConfig;
  /** Playable U-boat view (enables the articulated 8.8 cm Deck Gun station camera). */
  readonly uboat?: Uboat;
  /** Optional centralized camera collision solver. */
  readonly collisionSolver?: CameraCollisionSolver;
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
  readonly #safeEye = new Vector3();
  readonly #depenRes: DepenetrationResult = {
    x: 0,
    y: 0,
    z: 0,
    resolved: false,
    hitVesselId: null,
    hitShapeIndex: -1,
  };
  readonly #freeRes: FreeRoamResolution = {
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    collided: false,
    penetrationResolved: false,
  };
  readonly #orbitRes: OrbitResolution = {
    radius: 86,
    x: 0,
    y: 0,
    z: 0,
    squeezed: false,
    collided: false,
  };
  #collisionSolver: CameraCollisionSolver | null;
  #desiredOrbitRadius = 86;
  #appliedOrbitRadius = 86;
  #smoothedOrbitRadius = 86;
  #squeezeAlpha = 0;
  #squeezeBeta = 0;
  #prevFreeX = 0;
  #prevFreeY = 10;
  #prevFreeZ = 0;
  #mode: CameraMode = 'orbit';
  #previousFollowMode: FollowCameraMode = 'orbit';
  #shakeAmp = 0;
  #shakeTimeS = 0;
  #shakeProfile: CameraShakeProfile = 'blast';
  /** Boat-conducted structural & optical shock (affects periscope/bridge/deckGun/orbit, never freeRoam). */
  #hullShockAmp = 0;
  #hullShockTimeS = 0;
  #periscopeOpticalShock = 0;
  #stressVib = 0;
  #stressTimeS = 0;
  #shakeMode: CameraMode | null = null;
  #shakeX = 0;
  #shakeY = 0;
  #shakeZ = 0;
  /** Accessibility motion multiplier in [0, 1] (0.25 when reduced camera motion is enabled). */
  #motionScale = 1;

  constructor(scene: Scene, target: TransformNode, options: CameraRigOptions) {
    this.#scene = scene;
    this.#attachControls = options.attachControls;
    this.#collisionSolver = options.collisionSolver ?? null;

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

  /** Attaches or replaces the centralized camera collision solver. */
  setCollisionSolver(solver: CameraCollisionSolver | null): void {
    this.#collisionSolver = solver;
  }

  /** Requested orbital distance before collision pull-in / self-hull push-out. */
  get desiredOrbitRadius(): number {
    return this.#desiredOrbitRadius;
  }

  /**
   * Switches to Free Roam looking from `eye` at `target` (dev inspection presets).
   * Validates the starting eye against vessel colliders so presets never spawn inside a hull.
   * Returns true when Free Roam was entered by this call.
   */
  inspectFrom(eye: Vector3, target: Vector3): boolean {
    this.#clearShakeOffset();
    this.#clearSqueezeOffset();
    const entered = this.#mode !== 'freeRoam';
    if (this.isStationView) this.#exitStation();
    if (entered) this.#enterFreeRoam(false);
    this.#safeEye.copyFrom(eye);
    if (this.#collisionSolver) {
      this.#collisionSolver.resolveDepenetration(
        eye.x,
        eye.y,
        eye.z,
        this.#collisionSolver.config.cameraRadiusM,
        this.#depenRes,
      );
      this.#safeEye.set(this.#depenRes.x, this.#depenRes.y, this.#depenRes.z);
    }
    this.freeRoam.activateFrom(this.#safeEye, target, false);
    this.#prevFreeX = this.#safeEye.x;
    this.#prevFreeY = this.#safeEye.y;
    this.#prevFreeZ = this.#safeEye.z;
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
    // Soft ceiling prevents consecutive salvos from shaking the camera out of readability.
    this.#shakeAmp = Math.min(1.35, this.#shakeAmp * 0.42 + intensity);
    this.#shakeTimeS = 0;
    this.#shakeProfile = profile;
  }

  /**
   * Adds boat-conducted hydrodynamic blast shock affecting boat-mounted perspectives
   * (periscope optical stabilization upset, bridge/deckGun mast shudder, restrained external kick),
   * strictly leaving the independent Free Roam observer unaffected.
   */
  addSubmarineBlastShock(intensity: number): void {
    if (!(intensity > 0)) return;
    this.#hullShockAmp = Math.min(1.25, this.#hullShockAmp * 0.4 + intensity);
    this.#hullShockTimeS = 0;
  }

  /** Decaying optical vibration level in [0, 1] for periscope lens shader & reticle tremor. */
  get periscopeOpticalShock(): number {
    return this.#periscopeOpticalShock;
  }

  /** Sets subtle continuous structural stress vibration in [0, 1] (warning / dangerous / critical depth). */
  setStressVibration(intensity: number): void {
    this.#stressVib = Math.min(1, Math.max(0, intensity));
  }

  /** Switches cleanly to an external cinematic framing around the submarine (e.g. implosion). */
  frameExternalCinematic(): void {
    this.#clearShakeOffset();
    this.#clearSqueezeOffset();
    if (this.#mode === 'freeRoam') {
      this.#exitFreeRoam();
    } else if (this.isStationView) {
      this.#exitStation();
    }
    this.#mode = 'orbit';
    this.#previousFollowMode = 'orbit';
    const nextRadius = Math.min(72, Math.max(42, this.#desiredOrbitRadius));
    this.camera.radius = nextRadius;
    this.#desiredOrbitRadius = nextRadius;
    this.#appliedOrbitRadius = nextRadius;
    this.#smoothedOrbitRadius = nextRadius;
    this.camera.beta = 1.48;
  }

  /**
   * Per-frame desired camera update (inputs, chase easing, shake). Call `resolveCollisions`
   * immediately after syncing vessel transforms and before rendering the scene. Allocation-free.
   */
  update(
    headingRad: number,
    frameDtS: number,
    input?: ActionSource,
    paused = false,
    periscopeExtension = 0,
  ): void {
    this.#clearShakeOffset();
    this.#clearSqueezeOffset();

    if (this.#mode === 'freeRoam') {
      const st = this.freeRoam.motionState;
      this.#prevFreeX = st.x;
      this.#prevFreeY = st.y;
      this.#prevFreeZ = st.z;
      this.freeRoam.update(input, frameDtS, paused);
    } else if (this.#mode === 'deckGun' && this.deckGun) {
      this.deckGun.update(frameDtS, input, paused);
    } else if (this.#mode === 'bridge' || this.#mode === 'periscope') {
      this.station.update(headingRad, periscopeExtension, frameDtS, input, paused);
    } else {
      const lower = this.camera.lowerRadiusLimit ?? 1;
      const upper = this.camera.upperRadiusLimit ?? 1000;
      if (Math.abs(this.camera.radius - this.#appliedOrbitRadius) > 1e-4) {
        this.#desiredOrbitRadius = clamp(this.camera.radius, lower, upper);
        this.#smoothedOrbitRadius = this.#desiredOrbitRadius;
      }
      this.camera.radius = this.#desiredOrbitRadius;
      // Process ArcRotate pointer/wheel/inertia deltas once here so collision resolution
      // runs on the exact final frame orientation and zoom before rendering.
      this.camera.update();
      this.#desiredOrbitRadius = clamp(this.camera.radius, lower, upper);

      if (this.#mode === 'chase' && frameDtS > 0 && !paused) {
        // ArcRotate places the camera at (cos a, sin a) on the XZ plane around the target;
        // astern of a boat heading h is (-sin h, -cos h).
        const desiredAlpha = Math.atan2(-Math.cos(headingRad), -Math.sin(headingRad));
        const delta = wrapPi(desiredAlpha - this.camera.alpha);
        this.camera.alpha += delta * (1 - Math.exp(-frameDtS * CHASE_EASE_PER_S));
      }
      this.camera.getViewMatrix(true);
    }
    this.#applyShakeOffset(paused ? 0 : frameDtS);
    if (this.#mode === 'orbit' || this.#mode === 'chase') {
      this.camera.getViewMatrix(true);
    }
  }

  /**
   * Enforces the active camera mode's collision policy against all synced vessel colliders
   * and refreshes the active camera's view/projection matrices prior to rendering. Allocation-free.
   */
  resolveCollisions(frameDtS: number): void {
    const solver = this.#collisionSolver;
    const spec = CAMERA_COLLISION_POLICIES[this.#mode];

    if (!solver || spec.policy === 'none') {
      if (solver) {
        const p = this.activePosition;
        solver.recordBypass(p.x, p.y, p.z);
      }
      this.#refreshActiveCameraMatrices();
      return;
    }

    if (spec.policy === 'orbit') {
      const lower = this.camera.lowerRadiusLimit ?? 1;
      const upper = this.camera.upperRadiusLimit ?? 1000;
      const target = this.camera.getTarget();
      const sinB = Math.sin(this.camera.beta);
      const cosB = Math.cos(this.camera.beta);
      const cosA = Math.cos(this.camera.alpha);
      const sinA = Math.sin(this.camera.alpha);
      const dirX = sinB * cosA;
      const dirY = cosB;
      const dirZ = sinB * sinA;

      solver.resolveOrbit(
        target.x,
        target.y,
        target.z,
        dirX,
        dirY,
        dirZ,
        this.#desiredOrbitRadius,
        this.#smoothedOrbitRadius,
        lower,
        upper,
        frameDtS,
        solver.domainState.hostVesselId,
        this.#orbitRes,
      );

      if (this.#orbitRes.squeezed) {
        const sdx = this.#orbitRes.x - target.x;
        const sdy = this.#orbitRes.y - target.y;
        const sdz = this.#orbitRes.z - target.z;
        const sRad = Math.max(0.01, Math.hypot(sdx, sdy, sdz));
        const safeAlpha = Math.atan2(sdz, sdx);
        const safeBeta = Math.acos(clamp(sdy / sRad, -1, 1));
        this.#squeezeAlpha = wrapPi(safeAlpha - this.camera.alpha);
        this.#squeezeBeta = safeBeta - this.camera.beta;
        this.camera.alpha += this.#squeezeAlpha;
        this.camera.beta += this.#squeezeBeta;
        this.camera.radius = sRad;
        this.#appliedOrbitRadius = sRad;
        this.#smoothedOrbitRadius = sRad;
      } else {
        this.camera.radius = this.#orbitRes.radius;
        this.#appliedOrbitRadius = this.#orbitRes.radius;
        this.#smoothedOrbitRadius = this.#orbitRes.radius;
      }
      this.camera.getViewMatrix(true);
      this.camera.getProjectionMatrix();
      return;
    }

    if (spec.policy === 'freeRoam') {
      const st = this.freeRoam.motionState;
      solver.resolveFreeRoam(
        this.#prevFreeX,
        this.#prevFreeY,
        this.#prevFreeZ,
        st.x,
        st.y,
        st.z,
        st.vx,
        st.vy,
        st.vz,
        this.#freeRes,
      );
      this.freeRoam.applyResolvedPose(
        this.#freeRes.x,
        this.#freeRes.y,
        this.#freeRes.z,
        this.#freeRes.vx,
        this.#freeRes.vy,
        this.#freeRes.vz,
      );
      this.#prevFreeX = this.#freeRes.x;
      this.#prevFreeY = this.#freeRes.y;
      this.#prevFreeZ = this.#freeRes.z;
      this.freeRoam.camera.getViewMatrix(true);
      this.freeRoam.camera.getProjectionMatrix();
    }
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
    this.#safeEye.copyFrom(this.camera.globalPosition);
    if (this.#collisionSolver) {
      this.#collisionSolver.resolveDepenetration(
        this.#safeEye.x,
        this.#safeEye.y,
        this.#safeEye.z,
        this.#collisionSolver.config.cameraRadiusM,
        this.#depenRes,
      );
      this.#safeEye.set(this.#depenRes.x, this.#depenRes.y, this.#depenRes.z);
    }
    this.camera.detachControl();
    this.#mode = 'freeRoam';
    this.freeRoam.activateFrom(this.#safeEye, this.#savedTarget, lockPointer);
    this.#prevFreeX = this.#safeEye.x;
    this.#prevFreeY = this.#safeEye.y;
    this.#prevFreeZ = this.#safeEye.z;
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
    this.#clearSqueezeOffset();
    this.freeRoam.deactivate();
    this.#mode = this.#previousFollowMode;
    this.#scene.activeCamera = this.camera;
    if (this.#attachControls) this.camera.attachControl();
  }

  #clearSqueezeOffset(): void {
    if (this.#squeezeAlpha === 0 && this.#squeezeBeta === 0) return;
    this.camera.alpha -= this.#squeezeAlpha;
    this.camera.beta -= this.#squeezeBeta;
    this.#squeezeAlpha = 0;
    this.#squeezeBeta = 0;
  }

  #refreshActiveCameraMatrices(): void {
    const active = this.#scene.activeCamera;
    if (!active) return;
    active.getViewMatrix(true);
    active.getProjectionMatrix();
  }

  #clearShakeOffset(): void {
    if (
      this.#shakeMode === null ||
      (this.#shakeX === 0 && this.#shakeY === 0 && this.#shakeZ === 0)
    ) {
      return;
    }
    if (this.#shakeMode === 'freeRoam') {
      this.freeRoam.camera.rotation.x -= this.#shakeX;
      this.freeRoam.camera.rotation.y -= this.#shakeY;
    } else if (this.#shakeMode === 'deckGun' && this.deckGun) {
      this.deckGun.camera.rotation.x -= this.#shakeX;
      this.deckGun.camera.rotation.y -= this.#shakeY;
    } else if (this.#shakeMode === 'bridge' || this.#shakeMode === 'periscope') {
      this.station.camera.rotation.x -= this.#shakeX;
      this.station.camera.rotation.y -= this.#shakeY;
      this.station.camera.rotation.z -= this.#shakeZ;
    } else {
      this.camera.beta -= this.#shakeX;
      this.camera.alpha -= this.#shakeY;
    }
    this.#shakeX = 0;
    this.#shakeY = 0;
    this.#shakeZ = 0;
    this.#shakeMode = null;
  }

  #applyShakeOffset(dtS: number): void {
    let dx = 0;
    let dy = 0;
    let dz = 0;
    const stepDt = Math.max(0, dtS);

    // 1. World-space acoustic/blast shockwave envelope (scaled by distance to the active camera).
    let worldEnv = 0;
    if (this.#shakeAmp > 0) {
      this.#shakeTimeS += stepDt;
      const decayS =
        this.#shakeProfile === 'impact' ? 0.34 : this.#shakeProfile === 'underwater' ? 0.54 : 0.46;
      worldEnv = this.#shakeAmp * Math.exp(-this.#shakeTimeS / decayS);
      if (worldEnv < 0.002) {
        this.#shakeAmp = 0;
        worldEnv = 0;
      }
    }

    // 2. Boat-conducted structural & mast stabilization upset envelope (never affects Free Roam).
    let hullEnv = 0;
    if (this.#hullShockAmp > 0) {
      this.#hullShockTimeS += stepDt;
      hullEnv = this.#hullShockAmp * Math.exp(-this.#hullShockTimeS / 1.15);
      if (hullEnv < 0.002) {
        this.#hullShockAmp = 0;
        hullEnv = 0;
      }
    }

    const t = this.#shakeTimeS;
    const ht = this.#hullShockTimeS;
    const fScale =
      this.#shakeProfile === 'impact' ? 1.38 : this.#shakeProfile === 'underwater' ? 0.72 : 1;

    // 3. Perspective-specific camera responses (never applying identical shake across all views).
    if (this.#mode === 'freeRoam') {
      // Free Roam is an independent world observer: only a very restrained proximity pulse
      // when the free camera itself sits close to a detonation, keeping the boat clearly observable.
      if (worldEnv > 0) {
        const s = 0.0048 * this.#motionScale;
        dx += worldEnv * s * Math.sin(t * 24 * fScale);
        dy += worldEnv * s * 0.75 * Math.sin(t * 19 * fScale + 0.8);
      }
      this.#periscopeOpticalShock = 0;
    } else if (this.#mode === 'periscope') {
      // Attack periscope: high-frequency optical lens tremor + slower damped mast whip &
      // temporary horizon stabilization upset (attenuated by sqrt(mag) so ×6 stays readable).
      const optEnv = Math.min(1.2, Math.max(hullEnv, worldEnv * 0.85));
      this.#periscopeOpticalShock = clamp(optEnv * this.#motionScale, 0, 1);
      if (optEnv > 0) {
        const magAtten = 1 / Math.sqrt(Math.max(1, this.station.magnification));
        const fastTremor = optEnv * Math.exp(-ht / 0.42) * 0.0052 * magAtten * this.#motionScale;
        const slowSway = optEnv * 0.0078 * magAtten * this.#motionScale;
        dx +=
          fastTremor * (Math.sin(ht * 46) + 0.5 * Math.sin(ht * 73 + 1.1)) +
          slowSway * Math.sin(ht * 7.8 + 0.4);
        dy +=
          fastTremor * 0.85 * (Math.sin(ht * 39 + 0.7) + 0.45 * Math.sin(ht * 64 + 2.0)) +
          slowSway * 0.72 * Math.cos(ht * 6.4);
        // Temporary subtle horizon roll stabilization upset inside the eyepiece (~<= 1.6 deg).
        dz += optEnv * 0.022 * this.#motionScale * Math.sin(ht * 5.2 + 0.3);
      }
    } else if (this.#mode === 'bridge' || this.#mode === 'deckGun') {
      // Open bridge / deck gun: crisp structural deck shock without submerged horizon sway.
      const deckEnv = Math.min(1.2, Math.max(worldEnv, hullEnv * 0.7));
      if (deckEnv > 0) {
        const s = 0.0078 * this.#motionScale;
        dx += deckEnv * s * (Math.sin(t * 32 * fScale) + 0.5 * Math.sin(t * 54 * fScale + 1.1));
        dy +=
          deckEnv *
          s *
          0.8 *
          (Math.sin(t * 25 * fScale + 0.6) + 0.45 * Math.sin(t * 46 * fScale + 2.1));
      }
      this.#periscopeOpticalShock = 0;
    } else {
      // External follow (orbit / chase): moderate proximity pressure thump that settles quickly
      // so the submarine's own multi-second 3D displacement, roll and pitch stay front and center.
      const extEnv = Math.min(1.2, worldEnv * 0.82 + hullEnv * 0.18);
      if (extEnv > 0) {
        const s = 0.0112 * this.#motionScale;
        dx += extEnv * s * (Math.sin(t * 27 * fScale) + 0.45 * Math.sin(t * 48 * fScale + 1.2));
        dy +=
          extEnv *
          s *
          0.78 *
          (Math.sin(t * 21 * fScale + 0.7) + 0.42 * Math.sin(t * 41 * fScale + 2.0));
      }
      this.#periscopeOpticalShock = 0;
    }

    if (this.#stressVib > 0.01 && this.#mode !== 'freeRoam') {
      this.#stressTimeS += stepDt;
      const st = this.#stressTimeS;
      // Restrained metallic hull shudder (subtle in warning, firm in critical, never arcade).
      const amp =
        this.#stressVib *
        this.#stressVib *
        (this.isStationView ? 0.0022 : 0.0032) *
        this.#motionScale;
      const pulse = 0.65 + 0.35 * Math.sin(st * 4.3);
      dx += amp * pulse * (Math.sin(st * 37) + 0.45 * Math.sin(st * 61 + 0.9));
      dy += amp * pulse * 0.8 * (Math.sin(st * 29 + 1.4) + 0.4 * Math.sin(st * 53 + 2.3));
    }

    if (dx === 0 && dy === 0 && dz === 0) return;

    if (this.#mode === 'freeRoam') {
      this.freeRoam.camera.rotation.x += dx;
      this.freeRoam.camera.rotation.y += dy;
    } else if (this.#mode === 'deckGun' && this.deckGun) {
      this.deckGun.camera.rotation.x += dx;
      this.deckGun.camera.rotation.y += dy;
    } else if (this.#mode === 'bridge' || this.#mode === 'periscope') {
      this.station.camera.rotation.x += dx;
      this.station.camera.rotation.y += dy;
      this.station.camera.rotation.z += dz;
    } else {
      this.camera.beta += dx;
      this.camera.alpha += dy;
    }
    this.#shakeX = dx;
    this.#shakeY = dy;
    this.#shakeZ = dz;
    this.#shakeMode = this.#mode;
  }
}

function wrapPi(angle: number): number {
  let a = angle % TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  else if (a <= -Math.PI) a += TWO_PI;
  return a;
}
