import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../../core/lifecycle.ts';
import {
  DEFAULT_SUBMARINE_WAVE_CONFIG,
  hullStationCount,
  hullStationOffsetM,
  type SubmarineWaveConfig,
} from '../../simulation/waves.ts';
import type { SubmarineState } from '../../simulation/types.ts';
import type { InterpolatedPose } from '../coordinates.ts';
import { KEEL_Y, PROPELLERS } from '../uboat/typeVIIC.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight } from '../waves.ts';

/** Debug drawing scales (developer tool only; never affect the simulation). */
export interface NavigationGizmoConfig {
  /** Metres of arrow per m/s of velocity through the water. */
  readonly velocityScaleM: number;
  /** Metres of arrow per kN of screw thrust. */
  readonly thrustScaleM: number;
  /** Half height of the tick drawn at each wave sampling point, m. */
  readonly sampleTickM: number;
}

export const DEFAULT_NAVIGATION_GIZMOS: NavigationGizmoConfig = Object.freeze({
  velocityScaleM: 4,
  thrustScaleM: 0.15,
  sampleTickM: 0.8,
});

const VELOCITY = new Color4(0.3, 1, 0.45, 1);
const THRUST = new Color4(1, 0.6, 0.15, 1);
const SAMPLE = new Color4(0.3, 0.85, 1, 1);

/**
 * Optional debug vectors (debug overlay in its `vectors` mode): velocity through the water,
 * screw thrust and the wave sampling points the hull's sea motion reads, at their sampled
 * height. One updatable line system, built on first use and updated in place every frame.
 */
export class NavigationGizmos implements Disposable {
  readonly #scene: Scene;
  readonly #cfg: NavigationGizmoConfig;
  readonly #wave: SubmarineWaveConfig;
  readonly #lines: Vector3[][];
  #mesh: LinesMesh | null = null;
  #enabled = false;

  constructor(
    scene: Scene,
    cfg: NavigationGizmoConfig = DEFAULT_NAVIGATION_GIZMOS,
    wave: SubmarineWaveConfig = DEFAULT_SUBMARINE_WAVE_CONFIG,
  ) {
    this.#scene = scene;
    this.#cfg = cfg;
    this.#wave = wave;
    const samples = hullStationCount(wave) * 2;
    this.#lines = Array.from({ length: 2 + samples }, () => [Vector3.Zero(), Vector3.Zero()]);
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  /** The line system, once built (for tests and inspection). */
  get mesh(): LinesMesh | null {
    return this.#mesh;
  }

  setEnabled(on: boolean): void {
    this.#enabled = on;
    if (on && !this.#mesh) this.#build();
    this.#mesh?.setEnabled(on);
  }

  /** Re-points every line from the interpolated pose and the latest simulated state. */
  update(pose: InterpolatedPose, sub: SubmarineState, timeS: number): void {
    const mesh = this.#mesh;
    if (!this.#enabled || !mesh) return;
    const cfg = this.#cfg;
    const sinH = Math.sin(pose.headingRad);
    const cosH = Math.cos(pose.headingRad);
    // Model origin sits at the design waterline: the keel is KEEL_Y below it.
    const originY = -pose.depthM - KEEL_Y + pose.seaHeaveM;
    const axisY = originY + KEEL_Y / 2;

    // Velocity through the water: surge along the heading plus sway to starboard.
    const surge = pose.speedMps * cfg.velocityScaleM;
    const sway = (sub.steering?.swayMps ?? 0) * cfg.velocityScaleM;
    const [v0, v1] = this.#lines[0]!;
    v0!.set(pose.x, axisY, pose.z);
    v1!.set(pose.x + sinH * surge + cosH * sway, axisY, pose.z + cosH * surge - sinH * sway);

    // Screw thrust, from the screws along the shaft line (negative = astern).
    const thrust = ((sub.propulsion?.thrustN ?? 0) / 1000) * cfg.thrustScaleM;
    const [t0, t1] = this.#lines[1]!;
    const sx = pose.x + sinH * PROPELLERS.z;
    const sz = pose.z + cosH * PROPELLERS.z;
    const sy = originY + PROPELLERS.y;
    t0!.set(sx, sy, sz);
    t1!.set(sx + sinH * thrust, sy, sz + cosH * thrust);

    // Wave sampling points, exactly where `hullWaveTarget` reads the surface.
    const wave = this.#wave;
    const submergenceM = Math.max(0, pose.depthM - wave.surfacedDraughtM);
    const arm = wave.waveRollArmM;
    const stations = hullStationCount(wave);
    for (let i = 0; i < stations; i++) {
      const s = hullStationOffsetM(i, wave);
      for (let side = 0; side < 2; side++) {
        const lateral = side === 0 ? arm : -arm;
        const x = pose.x + sinH * s + cosH * lateral;
        const z = pose.z + cosH * s - sinH * lateral;
        const h = sampleWaveHeight(x, z, timeS, DEFAULT_WAVE_COMPONENTS, submergenceM);
        const [a, b] = this.#lines[2 + i * 2 + side]!;
        a!.set(x, h - cfg.sampleTickM, z);
        b!.set(x, h + cfg.sampleTickM, z);
      }
    }
    CreateLineSystem('navigationGizmos', { lines: this.#lines, instance: mesh }, this.#scene);
    mesh.refreshBoundingInfo();
  }

  #build(): void {
    const colors = this.#lines.map((_, i) => {
      const c = i === 0 ? VELOCITY : i === 1 ? THRUST : SAMPLE;
      return [c, c];
    });
    const mesh = CreateLineSystem(
      'navigationGizmos',
      { lines: this.#lines, colors, updatable: true, useVertexAlpha: false },
      this.#scene,
    );
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.renderingGroupId = 1;
    this.#mesh = mesh;
  }

  dispose(): void {
    this.#mesh?.dispose();
    this.#mesh = null;
  }
}
