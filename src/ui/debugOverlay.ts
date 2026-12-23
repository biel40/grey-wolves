import type { Disposable } from '../core/lifecycle.ts';
import type { SimulationSnapshot } from '../simulation/types.ts';
import { setText } from './dom.ts';
import { navigationDebugLines } from './navigationDebug.ts';

export interface DebugStats {
  readonly fps: number;
  readonly activeMeshes: number;
  readonly totalVertices: number;
  readonly renderWidth: number;
  readonly renderHeight: number;
  readonly hardwareScaling: number;
  readonly navalParticles: number;
  readonly navalExplosions: number;
}

export interface DebugCameraCollisionInfo {
  readonly policy: string;
  readonly domain: string;
  readonly collided: boolean;
  readonly hitVesselId: string | null;
  readonly desiredX: number;
  readonly desiredY: number;
  readonly desiredZ: number;
  readonly resolvedX: number;
  readonly resolvedY: number;
  readonly resolvedZ: number;
  readonly activeVesselCount: number;
  readonly activeShapeCount: number;
}

export interface DebugEnvironment {
  readonly webGLVersion: number;
  readonly gpu: string;
}

const REFRESH_INTERVAL_S = 0.5;

/** Off, readouts, or readouts plus the 3D navigation vectors (`?debug=vectors`). */
export type DebugMode = 'off' | 'panel' | 'vectors';

const NEXT_MODE: Readonly<Record<DebugMode, DebugMode>> = {
  off: 'panel',
  panel: 'vectors',
  vectors: 'off',
};

/**
 * Developer overlay (` cycles off → readouts → readouts + vectors; `?debug` in the URL). Shows
 * measured and simulated values only; targets from the brief are never presented as results.
 * Never part of the player's interface.
 */
export class DebugOverlay implements Disposable {
  readonly element: HTMLPreElement;
  readonly #environment: DebugEnvironment;
  #elapsedS = 0;
  #frames = 0;
  #frameTimeSumS = 0;
  #worstFrameS = 0;
  #mode: DebugMode;

  constructor(container: HTMLElement, environment: DebugEnvironment, mode: DebugMode) {
    this.#environment = environment;
    this.#mode = mode;
    this.element = document.createElement('pre');
    this.element.className = 'debug-overlay';
    this.element.hidden = mode === 'off';
    this.element.setAttribute('aria-hidden', 'true');
    container.append(this.element);
  }

  get visible(): boolean {
    return !this.element.hidden;
  }

  get mode(): DebugMode {
    return this.#mode;
  }

  /** Advances to the next mode and returns it. */
  toggle(): DebugMode {
    this.#mode = NEXT_MODE[this.#mode];
    this.element.hidden = this.#mode === 'off';
    return this.#mode;
  }

  /** Accumulates frame timings and refreshes the text a couple of times per second. */
  update(
    frameDtS: number,
    getStats: () => DebugStats,
    droppedSteps: number,
    snapshot?: SimulationSnapshot,
    cameraCollision?: DebugCameraCollisionInfo,
  ): void {
    if (this.element.hidden) return;
    this.#frames++;
    this.#frameTimeSumS += frameDtS;
    if (frameDtS > this.#worstFrameS) this.#worstFrameS = frameDtS;
    this.#elapsedS += frameDtS;
    if (this.#elapsedS < REFRESH_INTERVAL_S) return;

    const stats = getStats();
    const avgMs = this.#frames > 0 ? (this.#frameTimeSumS / this.#frames) * 1000 : 0;
    const camLines = cameraCollision
      ? [
          `cam coll   ${cameraCollision.policy}/${cameraCollision.domain} ${cameraCollision.collided ? `HIT(${cameraCollision.hitVesselId ?? '?'})` : 'clear'} [${cameraCollision.activeVesselCount}v/${cameraCollision.activeShapeCount}s]`,
          `cam pos    des(${cameraCollision.desiredX.toFixed(1)},${cameraCollision.desiredY.toFixed(1)},${cameraCollision.desiredZ.toFixed(1)}) -> safe(${cameraCollision.resolvedX.toFixed(1)},${cameraCollision.resolvedY.toFixed(1)},${cameraCollision.resolvedZ.toFixed(1)})`,
        ]
      : [];
    setText(
      this.element,
      [
        `FPS        ${stats.fps.toFixed(0)}`,
        `frame      ${avgMs.toFixed(1)} ms avg / ${(this.#worstFrameS * 1000).toFixed(1)} ms max`,
        `render     ${stats.renderWidth}x${stats.renderHeight} @ scale ${stats.hardwareScaling.toFixed(2)}`,
        `dpr        ${window.devicePixelRatio.toFixed(2)}`,
        `meshes     ${stats.activeMeshes} active, ${stats.totalVertices} verts`,
        `naval fx   ${stats.navalExplosions} explosions, ${stats.navalParticles} particles`,
        `dropped    ${droppedSteps} ticks`,
        `WebGL      ${this.#environment.webGLVersion}`,
        `GPU        ${this.#environment.gpu}`,
        ...camLines,
        ...(snapshot ? navigationDebugLines(snapshot) : []),
      ].join('\n'),
    );
    this.#elapsedS = 0;
    this.#frames = 0;
    this.#frameTimeSumS = 0;
    this.#worstFrameS = 0;
  }

  dispose(): void {
    this.element.remove();
  }
}
