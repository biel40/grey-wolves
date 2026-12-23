import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';
import type { ActionSource } from '../core/input/actions.ts';
import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import { clamp } from '../simulation/math.ts';

/**
 * Configurable parameters for the Free Roam observation camera.
 * Tuned to feel weighted and silky like Silent Hunter III's external free camera
 * rather than a twitchy FPS character controller.
 */
export interface FreeRoamConfig {
  /** Default cruise translation speed, m/s. */
  readonly baseSpeedMps: number;
  /** Minimum adjustable base speed via mouse wheel, m/s. */
  readonly minSpeedMps: number;
  /** Maximum adjustable base speed via mouse wheel, m/s. */
  readonly maxSpeedMps: number;
  /** Multiplicative speed step per mouse-wheel notch. */
  readonly wheelSpeedFactor: number;
  /** Speed multiplier while Shift is held. */
  readonly boostMultiplier: number;
  /** Speed multiplier while Ctrl is held. */
  readonly precisionMultiplier: number;
  /** Radians of yaw/pitch per pixel of mouse movement. */
  readonly mouseSensitivityRadPerPx: number;
  /** Exponential velocity smoothing rate (1/s): lower = heavier cinematic momentum. */
  readonly velocitySmoothingPerS: number;
  /** Exponential look-orientation smoothing rate (1/s). */
  readonly orientationSmoothingPerS: number;
  /** Maximum up/down pitch magnitude in radians (prevents gimbal flip / roll). */
  readonly maxPitchRad: number;
  /** Clamp raw mouse delta per event to suppress browser pointer-lock spike frames. */
  readonly maxMouseDeltaPx: number;
}

export const DEFAULT_FREE_ROAM_CONFIG: FreeRoamConfig = Object.freeze({
  baseSpeedMps: 24,
  minSpeedMps: 3,
  maxSpeedMps: 180,
  wheelSpeedFactor: 1.18,
  boostMultiplier: 3.0,
  precisionMultiplier: 0.22,
  mouseSensitivityRadPerPx: 0.0022,
  velocitySmoothingPerS: 7.5,
  orientationSmoothingPerS: 16.0,
  maxPitchRad: 1.48,
  maxMouseDeltaPx: 220,
});

/** Pure mutable motion state for allocation-free per-frame Free Roam updates. */
export interface FreeRoamMotionState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yawRad: number;
  pitchRad: number;
  targetYawRad: number;
  targetPitchRad: number;
  baseSpeedMps: number;
}

export function createFreeRoamState(
  config: FreeRoamConfig = DEFAULT_FREE_ROAM_CONFIG,
): FreeRoamMotionState {
  return {
    x: 0,
    y: 10,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    yawRad: 0,
    pitchRad: 0,
    targetYawRad: 0,
    targetPitchRad: 0,
    baseSpeedMps: config.baseSpeedMps,
  };
}

/**
 * Aligns the Free Roam camera seamlessly to an existing eye position and look target
 * with zero roll and zero initial velocity, preventing abrupt jumps on entry.
 */
export function initFreeRoamFromLook(
  state: FreeRoamMotionState,
  eyeX: number,
  eyeY: number,
  eyeZ: number,
  targetX: number,
  targetY: number,
  targetZ: number,
  config: FreeRoamConfig = DEFAULT_FREE_ROAM_CONFIG,
): void {
  const dx = targetX - eyeX;
  const dy = targetY - eyeY;
  const dz = targetZ - eyeZ;
  const horiz = Math.hypot(dx, dz);
  const yaw = horiz > 1e-6 ? Math.atan2(dx, dz) : state.yawRad;
  // Babylon left-handed Y-up: positive rotation.x pitches +Z downward (-Y).
  const pitch = clamp(
    Math.atan2(-dy, Math.max(horiz, 1e-6)),
    -config.maxPitchRad,
    config.maxPitchRad,
  );

  state.x = eyeX;
  state.y = eyeY;
  state.z = eyeZ;
  state.vx = 0;
  state.vy = 0;
  state.vz = 0;
  state.yawRad = yaw;
  state.pitchRad = pitch;
  state.targetYawRad = yaw;
  state.targetPitchRad = pitch;
}

/** Applies pointer look deltas to target yaw/pitch (clamped, zero roll). */
export function applyFreeRoamLookDelta(
  state: FreeRoamMotionState,
  deltaX: number,
  deltaY: number,
  config: FreeRoamConfig = DEFAULT_FREE_ROAM_CONFIG,
): void {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return;
  const clampedX = clamp(deltaX, -config.maxMouseDeltaPx, config.maxMouseDeltaPx);
  const clampedY = clamp(deltaY, -config.maxMouseDeltaPx, config.maxMouseDeltaPx);
  state.targetYawRad += clampedX * config.mouseSensitivityRadPerPx;
  state.targetPitchRad = clamp(
    state.targetPitchRad + clampedY * config.mouseSensitivityRadPerPx,
    -config.maxPitchRad,
    config.maxPitchRad,
  );
}

/** Adjusts Free Roam base cruise speed from mouse-wheel delta (scroll up = faster). */
export function adjustFreeRoamSpeed(
  state: FreeRoamMotionState,
  wheelDeltaY: number,
  config: FreeRoamConfig = DEFAULT_FREE_ROAM_CONFIG,
): number {
  if (!Number.isFinite(wheelDeltaY) || wheelDeltaY === 0) return state.baseSpeedMps;
  const factor = wheelDeltaY < 0 ? config.wheelSpeedFactor : 1 / config.wheelSpeedFactor;
  state.baseSpeedMps = clamp(state.baseSpeedMps * factor, config.minSpeedMps, config.maxSpeedMps);
  return state.baseSpeedMps;
}

export interface FreeRoamControlInput {
  /** +1 forward (W), -1 backward (S). */
  readonly forward: number;
  /** +1 right (D), -1 left (A). */
  readonly right: number;
  /** +1 ascend (E), -1 descend (Q). */
  readonly up: number;
  readonly boost: boolean;
  readonly precision: boolean;
}

/**
 * Advances Free Roam camera orientation and position with frame-rate-independent
 * exponential smoothing. Unrestricted above and below water; strictly zero roll.
 * Allocation-free.
 */
export function stepFreeRoamMotion(
  state: FreeRoamMotionState,
  controls: FreeRoamControlInput,
  dtS: number,
  config: FreeRoamConfig = DEFAULT_FREE_ROAM_CONFIG,
): void {
  if (!Number.isFinite(dtS) || dtS <= 0) return;
  const dt = Math.min(dtS, 0.25);

  const rotAlpha = 1 - Math.exp(-dt * config.orientationSmoothingPerS);
  state.yawRad += (state.targetYawRad - state.yawRad) * rotAlpha;
  state.pitchRad += (state.targetPitchRad - state.pitchRad) * rotAlpha;
  state.pitchRad = clamp(state.pitchRad, -config.maxPitchRad, config.maxPitchRad);

  const sinYaw = Math.sin(state.yawRad);
  const cosYaw = Math.cos(state.yawRad);
  const cosPitch = Math.cos(state.pitchRad);
  const sinPitch = Math.sin(state.pitchRad);

  // Camera-relative 3D forward vector (matches Babylon YXZ Euler with roll = 0).
  const fx = sinYaw * cosPitch;
  const fy = -sinPitch;
  const fz = cosYaw * cosPitch;

  // Horizon-level camera right vector (zero roll).
  const rx = cosYaw;
  const rz = -sinYaw;

  let wishX = fx * controls.forward + rx * controls.right;
  let wishY = fy * controls.forward + controls.up;
  let wishZ = fz * controls.forward + rz * controls.right;

  const wishLen = Math.hypot(wishX, wishY, wishZ);
  if (wishLen > 1) {
    wishX /= wishLen;
    wishY /= wishLen;
    wishZ /= wishLen;
  }

  const speedScale = controls.precision
    ? config.precisionMultiplier
    : controls.boost
      ? config.boostMultiplier
      : 1;
  const speed = state.baseSpeedMps * speedScale;

  const targetVx = wishX * speed;
  const targetVy = wishY * speed;
  const targetVz = wishZ * speed;

  const velAlpha = 1 - Math.exp(-dt * config.velocitySmoothingPerS);
  state.vx += (targetVx - state.vx) * velAlpha;
  state.vy += (targetVy - state.vy) * velAlpha;
  state.vz += (targetVz - state.vz) * velAlpha;

  if (wishLen === 0 && Math.hypot(state.vx, state.vy, state.vz) < 1e-4) {
    state.vx = 0;
    state.vy = 0;
    state.vz = 0;
  }

  state.x += state.vx * dt;
  state.y += state.vy * dt;
  state.z += state.vz * dt;
}

/**
 * Babylon.js controller for the independent Free Roam camera.
 * Uses pointer lock on desktop when available, with smooth drag-to-look fallback
 * when pointer lock is inactive or unsupported.
 */
export class FreeRoamCameraController implements Disposable {
  readonly camera: FreeCamera;
  readonly #config: FreeRoamConfig;
  readonly #canvas: HTMLCanvasElement | null;
  readonly #attachControls: boolean;
  readonly #bag = new DisposableBag();
  readonly #state: FreeRoamMotionState;
  readonly #controls: {
    forward: number;
    right: number;
    up: number;
    boost: boolean;
    precision: boolean;
  } = { forward: 0, right: 0, up: 0, boost: false, precision: false };

  #active = false;
  #paused = false;
  #pointerLocked = false;
  #dragging = false;
  #lastPointerX = 0;
  #lastPointerY = 0;
  #disposed = false;

  constructor(
    scene: Scene,
    attachControls: boolean,
    config: FreeRoamConfig = DEFAULT_FREE_ROAM_CONFIG,
  ) {
    this.#config = config;
    this.#attachControls = attachControls;
    this.#state = createFreeRoamState(config);
    this.#canvas = scene.getEngine().getRenderingCanvas();

    const camera = new FreeCamera('freeRoamCamera', Vector3.Zero(), scene);
    camera.rotationQuaternion = null;
    camera.minZ = 0.22;
    camera.maxZ = 12000;
    camera.fov = 0.9;
    camera.inertia = 0;
    // All movement and look inputs come through our semantic/pointer-lock controller.
    camera.inputs.clear();
    this.camera = camera;

    if (attachControls && this.#canvas) {
      this.#bindPointerListeners(this.#canvas);
    }
  }

  get active(): boolean {
    return this.#active;
  }

  get pointerLocked(): boolean {
    return this.#pointerLocked;
  }

  get baseSpeedMps(): number {
    return this.#state.baseSpeedMps;
  }

  /** Read-only view of the current Free Roam position, velocity and orientation state. */
  get motionState(): Readonly<FreeRoamMotionState> {
    return this.#state;
  }

  /**
   * Commits a collision-resolved world position and slid velocity back into the Free Roam
   * kinematics state and camera transform (allocation-free).
   */
  applyResolvedPose(x: number, y: number, z: number, vx: number, vy: number, vz: number): void {
    this.#state.x = x;
    this.#state.y = y;
    this.#state.z = z;
    this.#state.vx = vx;
    this.#state.vy = vy;
    this.#state.vz = vz;
    this.#syncCamera();
  }

  /**
   * Enters Free Roam seamlessly from the current external camera pose. `lockPointer` = false
   * keeps the cursor free (e.g. when entered from an on-screen dev control).
   */
  activateFrom(eye: Vector3, target: Vector3, lockPointer = true): void {
    if (this.#disposed) return;
    initFreeRoamFromLook(
      this.#state,
      eye.x,
      eye.y,
      eye.z,
      target.x,
      target.y,
      target.z,
      this.#config,
    );
    this.#syncCamera();
    this.#active = true;
    this.#dragging = false;
    if (lockPointer && this.#attachControls && !this.#paused) {
      this.#requestPointerLock();
    }
  }

  /** Leaves Free Roam, releases pointer lock and clears residual motion. */
  deactivate(): void {
    if (!this.#active) return;
    this.#active = false;
    this.#dragging = false;
    this.#state.vx = 0;
    this.#state.vy = 0;
    this.#state.vz = 0;
    this.#exitPointerLock();
  }

  setPaused(paused: boolean): void {
    if (this.#paused === paused) return;
    this.#paused = paused;
    if (paused) {
      this.#dragging = false;
      this.#state.vx = 0;
      this.#state.vy = 0;
      this.#state.vz = 0;
      this.#exitPointerLock();
    }
  }

  /** Per-frame update reading semantic actions. Allocation-free. */
  update(input: ActionSource | undefined, frameDtS: number, paused: boolean): void {
    if (!this.#active || this.#disposed) return;
    this.setPaused(paused);
    if (paused || frameDtS <= 0) return;

    const c = this.#controls;
    if (input) {
      c.forward = (input.isHeld('speedUp') ? 1 : 0) - (input.isHeld('speedDown') ? 1 : 0);
      c.right = (input.isHeld('turnStarboard') ? 1 : 0) - (input.isHeld('turnPort') ? 1 : 0);
      // Q = descend (-Y), E = ascend (+Y) in Free Roam.
      c.up = (input.isHeld('depthDown') ? 1 : 0) - (input.isHeld('depthUp') ? 1 : 0);
      c.boost = input.isHeld('cameraBoost');
      c.precision = input.isHeld('cameraPrecision');
    } else {
      c.forward = 0;
      c.right = 0;
      c.up = 0;
      c.boost = false;
      c.precision = false;
    }

    stepFreeRoamMotion(this.#state, c, frameDtS, this.#config);
    this.#syncCamera();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.deactivate();
    this.#bag.dispose();
  }

  #syncCamera(): void {
    this.camera.position.set(this.#state.x, this.#state.y, this.#state.z);
    // Explicitly keep roll (z) at 0 to avoid unwanted camera roll.
    this.camera.rotation.set(this.#state.pitchRad, this.#state.yawRad, 0);
  }

  #bindPointerListeners(canvas: HTMLCanvasElement): void {
    const doc = canvas.ownerDocument;
    const win = doc.defaultView;

    this.#bag.listen(doc, 'pointerlockchange', () => {
      this.#pointerLocked = doc.pointerLockElement === canvas;
      if (this.#pointerLocked) this.#dragging = false;
    });

    this.#bag.listen(doc, 'pointerlockerror', () => {
      this.#pointerLocked = false;
    });

    this.#bag.listen(canvas, 'pointerdown', (event: PointerEvent) => {
      if (!this.#active || this.#paused) return;
      if (event.button !== 0 && event.button !== 2) return;
      this.#dragging = true;
      this.#lastPointerX = event.clientX;
      this.#lastPointerY = event.clientY;
      canvas.focus({ preventScroll: true });
      if (!this.#pointerLocked && event.pointerType === 'mouse' && event.button === 0) {
        this.#requestPointerLock();
      }
    });

    this.#bag.listen(doc, 'pointermove', (event: PointerEvent) => {
      if (!this.#active || this.#paused) return;
      if (this.#pointerLocked) {
        applyFreeRoamLookDelta(this.#state, event.movementX, event.movementY, this.#config);
      } else if (this.#dragging) {
        const dx = event.clientX - this.#lastPointerX;
        const dy = event.clientY - this.#lastPointerY;
        this.#lastPointerX = event.clientX;
        this.#lastPointerY = event.clientY;
        applyFreeRoamLookDelta(this.#state, dx, dy, this.#config);
      }
    });

    const endDrag = (): void => {
      this.#dragging = false;
    };
    this.#bag.listen(doc, 'pointerup', endDrag);
    this.#bag.listen(doc, 'pointercancel', endDrag);
    if (win) this.#bag.listen(win, 'blur', endDrag);

    this.#bag.listen(
      canvas,
      'wheel',
      (event: WheelEvent) => {
        if (!this.#active || this.#paused) return;
        event.preventDefault();
        adjustFreeRoamSpeed(this.#state, event.deltaY, this.#config);
      },
      { passive: false },
    );
  }

  #requestPointerLock(): void {
    const canvas = this.#canvas;
    if (!canvas || typeof canvas.requestPointerLock !== 'function') return;
    try {
      const maybePromise: unknown = canvas.requestPointerLock();
      if (
        maybePromise !== null &&
        typeof maybePromise === 'object' &&
        'catch' in maybePromise &&
        typeof (maybePromise as Promise<void>).catch === 'function'
      ) {
        void (maybePromise as Promise<void>).catch(() => {});
      }
    } catch {
      // Pointer lock unavailable (e.g. headless or non-gesture context); drag-look remains active.
    }
  }

  #exitPointerLock(): void {
    const doc = this.#canvas?.ownerDocument;
    if (!doc || doc.pointerLockElement !== this.#canvas) {
      this.#pointerLocked = false;
      return;
    }
    try {
      doc.exitPointerLock?.();
    } catch {
      // Ignore environments without exitPointerLock.
    }
    this.#pointerLocked = false;
  }
}
