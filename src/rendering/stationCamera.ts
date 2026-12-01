import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import type { ActionSource } from '../core/input/actions.ts';
import { DisposableBag } from '../core/lifecycle.ts';
import { PERISCOPE_TRAVEL_M } from './uboat/fittingsGeometry.ts';
import { BRIDGE_TOP_Y, TOWER } from './uboat/typeVIIC.ts';

export type StationView = 'bridge' | 'periscope';

/** Provisional optics tuning for the bridge watch and the attack periscope. */
export interface StationOpticsConfig {
  /** Eye height above the design waterline and position along the hull, model metres. */
  readonly bridgeEyeY: number;
  readonly bridgeEyeZ: number;
  /** Attack-periscope eyepiece height when retracted (it then sits inside the tower). */
  readonly periscopeHeadLoweredY: number;
  readonly periscopeEyeZ: number;
  /** Vertical field of view at 1x, radians. */
  readonly baseFovRad: number;
  /** Magnifications cycled by the zoom control. */
  readonly bridgeZooms: readonly number[];
  readonly binocularZoom: number;
  readonly periscopeZooms: readonly number[];
  /** Training rate with the arrow keys at 1x (slower when magnified), rad/s. */
  readonly trainRateRadPerS: number;
  /** Drag sensitivity at 1x, radians per CSS pixel. */
  readonly dragRadPerPx: number;
  readonly maxPitchRad: number;
}

export const DEFAULT_STATION_OPTICS: StationOpticsConfig = Object.freeze({
  bridgeEyeY: BRIDGE_TOP_Y + 0.35,
  bridgeEyeZ: TOWER.topFrontZ - 1.2,
  periscopeHeadLoweredY: BRIDGE_TOP_Y + 0.4,
  periscopeEyeZ: TOWER.attackPeriscopeZ,
  baseFovRad: 0.82,
  bridgeZooms: Object.freeze([1]),
  binocularZoom: 7,
  periscopeZooms: Object.freeze([1.5, 6]),
  trainRateRadPerS: 0.9,
  dragRadPerPx: 0.0035,
  maxPitchRad: 0.35,
});

/** Vertical FOV giving `magnification` relative to `baseFovRad`. */
export function magnifiedFov(baseFovRad: number, magnification: number): number {
  return 2 * Math.atan(Math.tan(baseFovRad / 2) / Math.max(1, magnification));
}

/** Wraps an angle to (-PI, PI]. */
export function wrapAngle(angle: number): number {
  const twoPi = Math.PI * 2;
  let a = angle % twoPi;
  if (a > Math.PI) a -= twoPi;
  else if (a <= -Math.PI) a += twoPi;
  return a;
}

/** Eye height of the attack periscope for a mast extension in [0, 1]. */
export function periscopeEyeY(extension: number, config: StationOpticsConfig): number {
  const e = Math.min(1, Math.max(0, extension));
  return config.periscopeHeadLoweredY + e * PERISCOPE_TRAVEL_M.attack;
}

/**
 * Bridge and attack-periscope view. The eye rides the boat (heave, pitch and roll come from
 * its world matrix) while the line of sight stays level, like a stabilised look-out.
 * Bearing is relative to the bow; per-frame work is allocation-free.
 */
export class StationCamera {
  readonly camera: FreeCamera;
  readonly #config: StationOpticsConfig;
  readonly #boat: TransformNode;
  readonly #bag = new DisposableBag();
  readonly #local = new Vector3();
  #view: StationView | null = null;
  #bearingRad = 0;
  #pitchRad = 0;
  #zoomIndex = 0;
  #binoculars = false;
  #dragPointer: number | null = null;
  #dragX = 0;
  #dragY = 0;

  constructor(
    scene: Scene,
    boat: TransformNode,
    attachControls: boolean,
    config: StationOpticsConfig = DEFAULT_STATION_OPTICS,
  ) {
    this.#config = config;
    this.#boat = boat;
    const camera = new FreeCamera('stationCamera', new Vector3(0, 6, 0), scene, false);
    camera.inputs.clear();
    camera.minZ = 0.2;
    camera.maxZ = 12000;
    camera.fov = config.baseFovRad;
    this.camera = camera;
    const canvas = scene.getEngine().getRenderingCanvas();
    if (attachControls && canvas) this.#bindPointer(canvas);
  }

  get view(): StationView | null {
    return this.#view;
  }

  /** Line of sight relative to the bow, degrees in [0, 360). */
  get relativeBearingDeg(): number {
    const deg = (this.#bearingRad * 180) / Math.PI;
    return ((deg % 360) + 360) % 360;
  }

  /** Line of sight vertical elevation angle, degrees (+ = up, - = down). */
  get pitchDeg(): number {
    return (this.#pitchRad * 180) / Math.PI;
  }

  get magnification(): number {
    if (this.#view === 'bridge' && this.#binoculars) return this.#config.binocularZoom;
    const zooms = this.#zooms;
    return zooms[this.#zoomIndex % zooms.length] ?? 1;
  }

  get binoculars(): boolean {
    return this.#view === 'bridge' && this.#binoculars;
  }

  activate(view: StationView): void {
    if (this.#view !== view) {
      this.#zoomIndex = 0;
      this.#binoculars = false;
      this.#pitchRad = 0;
    }
    this.#view = view;
    this.#applyFov();
  }

  deactivate(): void {
    this.#view = null;
    this.#dragPointer = null;
  }

  /** Cycles the magnification (Tab); on the bridge it toggles the binoculars. */
  cycleZoom(): void {
    if (this.#view === 'bridge') {
      this.#binoculars = !this.#binoculars;
    } else {
      this.#zoomIndex = (this.#zoomIndex + 1) % this.#zooms.length;
    }
    this.#applyFov();
  }

  setBinoculars(on: boolean): void {
    this.#binoculars = on;
    this.#applyFov();
  }

  /** Trains the optic to a relative bearing (degrees from the bow). */
  setRelativeBearing(deg: number): void {
    this.#bearingRad = wrapAngle((deg * Math.PI) / 180);
  }

  /** Per-frame update after the boat pose is applied. */
  update(
    headingRad: number,
    periscopeExtension: number,
    frameDtS: number,
    input: ActionSource | undefined,
    paused: boolean,
  ): void {
    const view = this.#view;
    if (view === null) return;
    if (input && !paused && frameDtS > 0) {
      const dir = (input.isHeld('trainRight') ? 1 : 0) - (input.isHeld('trainLeft') ? 1 : 0);
      if (dir !== 0) {
        const rate = this.#config.trainRateRadPerS / Math.sqrt(this.magnification);
        this.#bearingRad = wrapAngle(this.#bearingRad + dir * rate * frameDtS);
      }
    }
    const c = this.#config;
    const eyeY = view === 'bridge' ? c.bridgeEyeY : periscopeEyeY(periscopeExtension, c);
    const eyeZ = view === 'bridge' ? c.bridgeEyeZ : c.periscopeEyeZ;
    this.#local.set(0, eyeY, eyeZ);
    this.#boat.computeWorldMatrix(true);
    Vector3.TransformCoordinatesToRef(
      this.#local,
      this.#boat.getWorldMatrix(),
      this.camera.position,
    );
    this.camera.rotation.set(-this.#pitchRad, headingRad + this.#bearingRad, 0);
  }

  dispose(): void {
    this.#bag.dispose();
    this.camera.dispose();
  }

  get #zooms(): readonly number[] {
    return this.#view === 'bridge' ? this.#config.bridgeZooms : this.#config.periscopeZooms;
  }

  #applyFov(): void {
    this.camera.fov = magnifiedFov(this.#config.baseFovRad, this.magnification);
  }

  #bindPointer(canvas: HTMLCanvasElement): void {
    this.#bag.listen(canvas, 'pointerdown', (event: PointerEvent) => {
      if (this.#view === null || event.button !== 0) return;
      this.#dragPointer = event.pointerId;
      this.#dragX = event.clientX;
      this.#dragY = event.clientY;
      canvas.setPointerCapture?.(event.pointerId);
    });
    this.#bag.listen(canvas, 'pointermove', (event: PointerEvent) => {
      if (this.#view === null || event.pointerId !== this.#dragPointer) return;
      const scale = this.#config.dragRadPerPx / this.magnification;
      this.#bearingRad = wrapAngle(this.#bearingRad + (event.clientX - this.#dragX) * scale);
      const max = this.#config.maxPitchRad;
      this.#pitchRad = Math.min(
        max,
        Math.max(-max, this.#pitchRad + (event.clientY - this.#dragY) * scale),
      );
      this.#dragX = event.clientX;
      this.#dragY = event.clientY;
    });
    const end = (event: PointerEvent): void => {
      if (event.pointerId === this.#dragPointer) this.#dragPointer = null;
    };
    this.#bag.listen(canvas, 'pointerup', end);
    this.#bag.listen(canvas, 'pointercancel', end);
    this.#bag.listen(canvas, 'lostpointercapture', end);
    this.#bag.listen(
      canvas,
      'wheel',
      (event: WheelEvent) => {
        if (this.#view === null) return;
        event.preventDefault();
        if (this.#view === 'periscope') {
          const zooms = this.#zooms;
          const next = this.#zoomIndex + (event.deltaY < 0 ? 1 : -1);
          this.#zoomIndex = Math.min(zooms.length - 1, Math.max(0, next));
        } else {
          this.#binoculars = event.deltaY < 0;
        }
        this.#applyFov();
      },
      { passive: false },
    );
  }
}
