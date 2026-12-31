import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';
import type { ActionSource } from '../core/input/actions.ts';
import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import {
  DEFAULT_DECK_GUN_CONFIG,
  DEFAULT_FLAK_CONFIG,
  mountAzimuth,
  type ArtilleryMountConfig,
} from '../simulation/artilleryMount.ts';
import { clamp } from '../simulation/math.ts';
import { magnifiedFov } from './stationCamera.ts';
import type { Uboat } from './uboat/uboat.ts';

/** Configurable feel and optics parameters for the Type VIIC 8.8 cm Deck Gun station. */
export interface DeckGunCameraConfig {
  /** Base vertical FOV in normal (1x) gunner view, radians. */
  readonly baseFovRad: number;
  /** Optical sight magnification steps (index 0 = 1x normal gunner view). */
  readonly zoomLevels: readonly number[];
  /** Mouse sensitivity at 1x magnification, degrees per CSS pixel (divided by magnification). */
  readonly mouseDegPerPx: number;
  /** Extra slow-down in the optical sight, where the target asks for small corrections (0..1). */
  readonly opticalSensitivity: number;
  /** Touch drag gain relative to the mouse: a fingertip is far less precise. */
  readonly touchSensitivity: number;
  /** Longest pointer step taken from one captured-mouse event, px (browsers report rare spikes). */
  readonly maxPointerStepPx: number;
  /** Keyboard fine-lay rate at 1x magnification, deg/s (divided by sqrt(magnification)). */
  readonly keyRateDegPerS: number;
  /** Fraction of that rate a key starts at, so a tap is a fine correction (0..1). */
  readonly keyRampStart: number;
  /** Time a key must be held to reach the full rate, s. */
  readonly keyRampS: number;
  /** Fraction of submarine hull roll inherited by the gunner camera up vector (0 = level, 1 = rigid). */
  readonly rollCoupling: number;
  /** Brief vertical camera kick on firing, radians. */
  readonly recoilKickRad: number;
  readonly recoilKickDecayS: number;
  /** Faster decay for automatic fire, so each round of a burst reads as its own jolt. */
  readonly flakKickDecayS: number;
  /** Backward eye travel per radian of kick, m. */
  readonly recoilPushM: number;
  /** Sideways share of the kick, alternating between Flak rounds. */
  readonly flakKickYaw: number;
  readonly normalNearClipM: number;
  /** Near clip in the optical sight, m: past the muzzle so the gun's own parts never fill the glass. */
  readonly opticalNearClipM: number;
  /** Cursor travel (px) below which a press-release without pointer lock counts as a click. */
  readonly clickSlopPx: number;
}

export const DEFAULT_DECK_GUN_CAMERA_CONFIG: DeckGunCameraConfig = Object.freeze({
  baseFovRad: 0.86,
  zoomLevels: Object.freeze([1, 2.5, 5]),
  mouseDegPerPx: 0.1,
  opticalSensitivity: 0.55,
  touchSensitivity: 0.7,
  maxPointerStepPx: 160,
  keyRateDegPerS: 20,
  keyRampStart: 0.08,
  keyRampS: 0.9,
  rollCoupling: 0.82,
  recoilKickRad: 0.03,
  recoilKickDecayS: 0.2,
  flakKickDecayS: 0.06,
  recoilPushM: 2.4,
  flakKickYaw: 0.4,
  normalNearClipM: 0.12,
  opticalNearClipM: 3.8,
  clickSlopPx: 6,
});

const WORLD_UP = new Vector3(0, 1, 0);

/**
 * Deck Gun station camera controller.
 *
 * The eye rides the articulated `Uboat` 8.8 cm SK C/35 gun (gunner position or the elevating
 * Zielfernrohr) and looks along the *ordered* lay, so the view answers the mouse immediately;
 * the barrel then slews at its finite rate and its actual bore is reported in NDC for the HUD.
 * Mouse aiming uses pointer lock (first click captures, `Esc` releases); without it, dragging
 * aims and a still click fires. Never mutates simulation state directly.
 */
export class DeckGunCamera implements Disposable {
  readonly camera: FreeCamera;
  readonly #uboat: Uboat;
  readonly #config: DeckGunCameraConfig;
  readonly #deckConfig: ArtilleryMountConfig;
  #mountConfig: ArtilleryMountConfig;
  #flak = false;
  #heldPointer: number | null = null;
  get triggerHeld() {
    return this.#heldPointer !== null;
  }
  readonly #bag = new DisposableBag();
  readonly #pos = new Vector3();
  readonly #fwd = new Vector3();
  readonly #up = new Vector3();
  readonly #bore = new Vector3();
  readonly #dir = new Vector3();
  readonly #right = new Vector3();
  readonly #camUp = new Vector3();
  readonly #target = new Vector3();
  readonly #projected = new Vector3();
  #active = false;
  #zoomIndex = 0;
  #sensitivity = 1;
  #keyHeldS = 0;
  #desiredAzimuthDeg = 0;
  #desiredElevationDeg = 2;
  #aimDirty = false;
  #fireRequested = false;
  #pointerLocked = false;
  #lockUnavailable = false;
  #dragPointer: number | null = null;
  #dragGain = 1;
  #dragX = 0;
  #dragY = 0;
  #dragTravelPx = 0;
  #dragFiresOnRelease = false;
  #recoilKick = 0;
  #kickSide = 1;
  #boreNdcX = Number.NaN;
  #boreNdcY = Number.NaN;
  #canvas: HTMLCanvasElement | null = null;

  constructor(
    scene: Scene,
    uboat: Uboat,
    attachControls: boolean,
    config: DeckGunCameraConfig = DEFAULT_DECK_GUN_CAMERA_CONFIG,
    mountConfig: ArtilleryMountConfig = DEFAULT_DECK_GUN_CONFIG,
  ) {
    this.#uboat = uboat;
    this.#config = config;
    this.#deckConfig = mountConfig;
    this.#mountConfig = mountConfig;

    const camera = new FreeCamera('deckGunCamera', new Vector3(0, 4, 10), scene, false);
    camera.inputs.clear();
    camera.minZ = config.normalNearClipM;
    camera.maxZ = 12000;
    camera.fov = config.baseFovRad;
    this.camera = camera;

    const canvas = scene.getEngine().getRenderingCanvas();
    this.#canvas = canvas;
    if (attachControls && canvas) this.#bindPointer(canvas);
  }

  get active(): boolean {
    return this.#active;
  }

  get opticalView(): boolean {
    return this.#zoomIndex > 0;
  }

  get magnification(): number {
    return this.#config.zoomLevels[this.#zoomIndex] ?? 1;
  }

  /** Current vertical field of view, radians. */
  get fovRad(): number {
    return this.camera.fov;
  }

  get desiredAzimuthDeg(): number {
    return this.#desiredAzimuthDeg;
  }

  get desiredElevationDeg(): number {
    return this.#desiredElevationDeg;
  }

  /** Gunner's eye, world space. */
  get eye(): Readonly<Vector3> {
    return this.#pos;
  }

  /** Unit line of sight through the crosshair, world space (recoil kick excluded). */
  get lineOfSight(): Readonly<Vector3> {
    return this.#fwd;
  }

  /** Player multiplier for mouse and touch aiming (1 = default). */
  setSensitivity(multiplier: number): void {
    this.#sensitivity = Math.max(0.05, multiplier);
  }

  /** True while the mouse is captured for aiming. */
  get pointerLocked(): boolean {
    return this.#pointerLocked;
  }

  /** Actual barrel bore in normalized device coordinates (x right, y up; NaN when off-view). */
  get boreNdcX(): number {
    return this.#boreNdcX;
  }

  get boreNdcY(): number {
    return this.#boreNdcY;
  }

  /** Activates the station camera and seeds desired aim from the mount's current pose. */
  activate(currentAzimuthDeg = 0, currentElevationDeg = 2, flak = false): void {
    this.#flak = flak;
    this.#mountConfig = flak ? DEFAULT_FLAK_CONFIG : this.#deckConfig;
    this.#recoilKick = 0;
    this.#active = true;
    this.#zoomIndex = 0;
    this.#desiredAzimuthDeg = clamp(
      currentAzimuthDeg,
      this.#mountConfig.minAzimuthDeg,
      this.#mountConfig.maxAzimuthDeg,
    );
    this.#desiredElevationDeg = clamp(
      currentElevationDeg,
      this.#mountConfig.minElevationDeg,
      this.#mountConfig.maxElevationDeg,
    );
    // On re-entry the last order can differ from the now stowed barrel.
    this.#aimDirty = flak;
    this.#heldPointer = null;
    this.#fireRequested = false;
    this.#dragPointer = null;
    this.#keyHeldS = 0;
    this.#boreNdcX = Number.NaN;
    this.#boreNdcY = Number.NaN;
    this.#applyFov();
  }

  deactivate(): void {
    this.#active = false;
    this.#heldPointer = null;
    this.#dragPointer = null;
    this.#fireRequested = false;
    this.#exitPointerLock();
  }

  /** Cycles between Normal View (1x) and Optical Sight magnifications (2.5x, 5x). */
  cycleZoom(): void {
    this.#zoomIndex = (this.#zoomIndex + 1) % this.#config.zoomLevels.length;
    this.#applyFov();
  }

  /** Toggles directly between Normal Gunner View (1x) and Optical Sight (2.5x). */
  toggleOpticalView(): void {
    this.#zoomIndex = this.#zoomIndex === 0 ? 1 : 0;
    this.#applyFov();
  }

  /** Steps through the optical magnifications only (2.5x, 5x), never leaving the sight. */
  stepOpticalZoom(): void {
    const next = this.#zoomIndex + 1;
    this.#zoomIndex = next < this.#config.zoomLevels.length ? next : 1;
    this.#applyFov();
  }

  /**
   * Projects a world point into the last rendered view, NDC (x right, y up; NaN when behind the
   * eye). Uses the camera's own matrix so the result stays glued to the sea through any shake.
   */
  projectToNdc(x: number, y: number, z: number, out: { x: number; y: number }): void {
    const ahead =
      (x - this.#pos.x) * this.#dir.x +
      (y - this.#pos.y) * this.#dir.y +
      (z - this.#pos.z) * this.#dir.z;
    if (!this.#active || ahead < 1) {
      out.x = Number.NaN;
      out.y = Number.NaN;
      return;
    }
    Vector3.TransformCoordinatesFromFloatsToRef(
      x,
      y,
      z,
      this.camera.getTransformationMatrix(),
      this.#projected,
    );
    out.x = this.#projected.x;
    out.y = this.#projected.y;
  }

  /** Applies a brief controlled recoil impulse (up and back) when the manned gun fires. */
  addRecoilKick(scale = 1): void {
    this.#recoilKick = Math.min(0.06, this.#recoilKick + this.#config.recoilKickRad * scale);
    this.#kickSide = -this.#kickSide;
  }

  /** Sets desired gun aim directly (e.g. from touch controls, gamepad or tests). */
  setDesiredAim(azimuthDeg: number, elevationDeg: number): void {
    const az = mountAzimuth(azimuthDeg, this.#mountConfig);
    const el = clamp(
      elevationDeg,
      this.#mountConfig.minElevationDeg,
      this.#mountConfig.maxElevationDeg,
    );
    if (az !== this.#desiredAzimuthDeg || el !== this.#desiredElevationDeg) {
      this.#desiredAzimuthDeg = az;
      this.#desiredElevationDeg = el;
      this.#aimDirty = true;
    }
  }

  /** Consumes pending aim update if player moved the mouse/keys since last read. */
  consumeAimUpdate(): { readonly azimuthDeg: number; readonly elevationDeg: number } | null {
    if (!this.#aimDirty) return null;
    this.#aimDirty = false;
    return { azimuthDeg: this.#desiredAzimuthDeg, elevationDeg: this.#desiredElevationDeg };
  }

  /** Consumes a pending left-click fire request. */
  consumeFireRequested(): boolean {
    if (!this.#fireRequested) return false;
    this.#fireRequested = false;
    return true;
  }

  /** Per-frame update after `uboat.update()` and `uboat.applyDeckGun()`. Allocation-free. */
  update(frameDtS: number, input: ActionSource | undefined, paused: boolean): void {
    if (!this.#active) return;

    const dt = Math.max(0, frameDtS);
    if (paused) {
      // A click while paused must never fire on resume, and the cursor belongs to the menu.
      this.#heldPointer = null;
      this.#fireRequested = false;
      this.#dragPointer = null;
      if (this.#pointerLocked) this.#exitPointerLock();
    } else if (input && dt > 0) {
      const yawDir = (input.isHeld('trainRight') ? 1 : 0) - (input.isHeld('trainLeft') ? 1 : 0);
      const pitchDir = (input.isHeld('elevateUp') ? 1 : 0) - (input.isHeld('elevateDown') ? 1 : 0);
      if (yawDir !== 0 || pitchDir !== 0) {
        // Starts slow and builds up: a tap nudges the sight, a held key swings the gun.
        const { keyRampStart, keyRampS, keyRateDegPerS } = this.#config;
        const ramp = clamp(this.#keyHeldS / Math.max(0.01, keyRampS), 0, 1);
        const rate =
          ((this.#flak ? this.#mountConfig.trainRateDegPerS : keyRateDegPerS) *
            (keyRampStart + (1 - keyRampStart) * ramp * ramp)) /
          Math.sqrt(this.magnification);
        this.#keyHeldS += dt;
        this.setDesiredAim(
          this.#desiredAzimuthDeg + yawDir * rate * dt,
          this.#desiredElevationDeg + pitchDir * rate * dt,
        );
      } else {
        this.#keyHeldS = 0;
      }
    }

    if (this.#recoilKick > 1e-4 && !paused && dt > 0) {
      const decayS = this.#flak ? this.#config.flakKickDecayS : this.#config.recoilKickDecayS;
      this.#recoilKick *= Math.exp(-dt / Math.max(0.02, decayS));
    } else if (!paused && this.#recoilKick <= 1e-4) {
      this.#recoilKick = 0;
    }

    const optical = this.opticalView;
    if (
      !this.#uboat.getDeckGunCameraPose(
        optical,
        this.#desiredAzimuthDeg,
        this.#desiredElevationDeg,
        this.#pos,
        this.#fwd,
        this.#up,
        this.#bore,
        this.#flak,
      )
    ) {
      this.#boreNdcX = Number.NaN;
      this.#boreNdcY = Number.NaN;
      return;
    }
    this.camera.minZ = optical ? this.#config.opticalNearClipM : this.#config.normalNearClipM;

    // Blend hull-rolled up with world up so waves feel vivid and physical without vertigo.
    const rc = this.#config.rollCoupling;
    this.camera.upVector.set(
      this.#up.x * rc + WORLD_UP.x * (1 - rc),
      this.#up.y * rc + WORLD_UP.y * (1 - rc),
      this.#up.z * rc + WORLD_UP.z * (1 - rc),
    );
    this.camera.upVector.normalize();

    const kickY = this.#flak ? this.#recoilKick / Math.sqrt(this.magnification) : this.#recoilKick;
    const kickX = this.#flak ? kickY * this.#config.flakKickYaw * this.#kickSide : 0;
    Vector3.CrossToRef(this.#up, this.#fwd, this.#right);
    this.#dir.set(
      this.#fwd.x + this.#up.x * kickY + this.#right.x * kickX,
      this.#fwd.y + this.#up.y * kickY + this.#right.y * kickX,
      this.#fwd.z + this.#up.z * kickY + this.#right.z * kickX,
    );
    this.#dir.normalize();
    const push = this.#recoilKick * this.#config.recoilPushM;
    this.#pos.set(
      this.#pos.x - this.#fwd.x * push,
      this.#pos.y - this.#fwd.y * push,
      this.#pos.z - this.#fwd.z * push,
    );
    this.camera.position.copyFrom(this.#pos);
    this.#target.set(
      this.#pos.x + this.#dir.x * 100,
      this.#pos.y + this.#dir.y * 100,
      this.#pos.z + this.#dir.z * 100,
    );
    this.camera.setTarget(this.#target);
    this.#projectBore();
  }

  dispose(): void {
    this.deactivate();
    this.#bag.dispose();
    this.camera.dispose();
  }

  /** Projects the barrel's actual bore axis into this camera's NDC (left-handed camera basis). */
  #projectBore(): void {
    Vector3.CrossToRef(this.camera.upVector, this.#dir, this.#right);
    this.#right.normalize();
    Vector3.CrossToRef(this.#dir, this.#right, this.#camUp);
    const depth = Vector3.Dot(this.#bore, this.#dir);
    if (depth < 0.05) {
      this.#boreNdcX = Number.NaN;
      this.#boreNdcY = Number.NaN;
      return;
    }
    const tanHalfV = Math.tan(this.camera.fov * 0.5);
    const aspect = this.camera.getScene().getEngine().getAspectRatio(this.camera) || 1;
    this.#boreNdcX = Vector3.Dot(this.#bore, this.#right) / depth / (tanHalfV * aspect);
    this.#boreNdcY = Vector3.Dot(this.#bore, this.#camUp) / depth / tanHalfV;
  }

  #applyFov(): void {
    this.camera.fov = magnifiedFov(this.#config.baseFovRad, this.magnification);
  }

  #applyPointerDelta(dx: number, dy: number, gain = 1): void {
    const optical = this.opticalView ? this.#config.opticalSensitivity : 1;
    const scale =
      (this.#config.mouseDegPerPx * this.#sensitivity * optical * gain) / this.magnification;
    this.setDesiredAim(
      this.#desiredAzimuthDeg + dx * scale,
      this.#desiredElevationDeg - dy * scale,
    );
  }

  #requestPointerLock(): void {
    const canvas = this.#canvas;
    if (!canvas || typeof canvas.requestPointerLock !== 'function') {
      this.#lockUnavailable = true;
      return;
    }
    try {
      const maybePromise: unknown = canvas.requestPointerLock();
      if (
        maybePromise !== null &&
        typeof maybePromise === 'object' &&
        'catch' in maybePromise &&
        typeof (maybePromise as Promise<void>).catch === 'function'
      ) {
        void (maybePromise as Promise<void>).catch(() => {
          this.#lockUnavailable = true;
        });
      }
    } catch {
      this.#lockUnavailable = true;
    }
  }

  #exitPointerLock(): void {
    const doc = this.#canvas?.ownerDocument;
    if (doc && doc.pointerLockElement === this.#canvas) {
      try {
        doc.exitPointerLock?.();
      } catch {
        // Ignore environments without exitPointerLock.
      }
    }
    this.#pointerLocked = false;
  }

  #bindPointer(canvas: HTMLCanvasElement): void {
    const doc = canvas.ownerDocument;

    this.#bag.listen(doc, 'pointerlockchange', () => {
      this.#pointerLocked = doc.pointerLockElement === canvas;
      if (this.#pointerLocked) this.#dragPointer = null;
      else this.#heldPointer = null;
    });
    this.#bag.listen(doc, 'pointerlockerror', () => {
      this.#pointerLocked = false;
      this.#lockUnavailable = true;
    });

    this.#bag.listen(canvas, 'contextmenu', (event: MouseEvent) => {
      if (!this.#active) return;
      event.preventDefault();
    });

    this.#bag.listen(canvas, 'pointerdown', (event: PointerEvent) => {
      if (!this.#active) return;
      if (event.button === 2) {
        event.preventDefault();
        this.toggleOpticalView();
        return;
      }
      if (event.button !== 0) return;
      if (this.#pointerLocked) {
        if (this.#flak) this.#heldPointer = event.pointerId;
        this.#fireRequested = true;
        return;
      }
      // A second finger (a tap on the sea, a resting palm) must not take over the aim.
      if (this.#dragPointer !== null && event.pointerType === 'touch') return;
      // Not captured: the press starts a drag-to-aim. With a mouse the first click captures the
      // pointer and never fires; where capture is unavailable a still click fires on release.
      this.#dragPointer = event.pointerId;
      this.#dragX = event.clientX;
      this.#dragY = event.clientY;
      this.#dragTravelPx = 0;
      const mouse = event.pointerType === 'mouse';
      this.#dragGain = event.pointerType === 'touch' ? this.#config.touchSensitivity : 1;
      if (mouse && !this.#lockUnavailable) this.#requestPointerLock();
      this.#dragFiresOnRelease = mouse && this.#lockUnavailable;
    });

    this.#bag.listen(doc, 'pointermove', (event: PointerEvent) => {
      if (!this.#active) return;
      if (this.#pointerLocked) {
        const max = this.#config.maxPointerStepPx;
        this.#applyPointerDelta(
          clamp(event.movementX, -max, max),
          clamp(event.movementY, -max, max),
        );
        return;
      }
      if (event.pointerId !== this.#dragPointer) return;
      const dx = event.clientX - this.#dragX;
      const dy = event.clientY - this.#dragY;
      this.#dragX = event.clientX;
      this.#dragY = event.clientY;
      this.#dragTravelPx += Math.abs(dx) + Math.abs(dy);
      this.#applyPointerDelta(dx, dy, this.#dragGain);
    });

    this.#bag.listen(canvas, 'blur', () => {
      this.#heldPointer = null;
      this.#fireRequested = false;
    });
    const endDrag = (event: PointerEvent): void => {
      if (event.pointerId === this.#heldPointer) this.#heldPointer = null;
      if (event.pointerId !== this.#dragPointer) return;
      this.#dragPointer = null;
      if (
        event.type === 'pointerup' &&
        this.#active &&
        this.#dragFiresOnRelease &&
        this.#dragTravelPx < this.#config.clickSlopPx
      ) {
        this.#fireRequested = true;
      }
    };
    this.#bag.listen(doc, 'pointerup', endDrag);
    this.#bag.listen(doc, 'pointercancel', endDrag);

    this.#bag.listen(
      canvas,
      'wheel',
      (event: WheelEvent) => {
        if (!this.#active) return;
        event.preventDefault();
        const next = this.#zoomIndex + (event.deltaY < 0 ? 1 : -1);
        this.#zoomIndex = clamp(next, 0, this.#config.zoomLevels.length - 1);
        this.#applyFov();
      },
      { passive: false },
    );
  }
}
