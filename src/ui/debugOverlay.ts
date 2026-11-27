import type { Disposable } from '../core/lifecycle.ts';
import { setText } from './dom.ts';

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

export interface DebugEnvironment {
  readonly webGLVersion: number;
  readonly gpu: string;
}

const REFRESH_INTERVAL_S = 0.5;

/**
 * Performance overlay (toggle with the ` key or ?debug in the URL). Shows measured
 * values only; targets from the brief are never presented as results.
 */
export class DebugOverlay implements Disposable {
  readonly element: HTMLPreElement;
  readonly #environment: DebugEnvironment;
  #elapsedS = 0;
  #frames = 0;
  #frameTimeSumS = 0;
  #worstFrameS = 0;

  constructor(container: HTMLElement, environment: DebugEnvironment, visible: boolean) {
    this.#environment = environment;
    this.element = document.createElement('pre');
    this.element.className = 'debug-overlay';
    this.element.hidden = !visible;
    this.element.setAttribute('aria-hidden', 'true');
    container.append(this.element);
  }

  get visible(): boolean {
    return !this.element.hidden;
  }

  toggle(): void {
    this.element.hidden = !this.element.hidden;
  }

  /** Accumulates frame timings and refreshes the text a couple of times per second. */
  update(frameDtS: number, getStats: () => DebugStats, droppedSteps: number): void {
    if (this.element.hidden) return;
    this.#frames++;
    this.#frameTimeSumS += frameDtS;
    if (frameDtS > this.#worstFrameS) this.#worstFrameS = frameDtS;
    this.#elapsedS += frameDtS;
    if (this.#elapsedS < REFRESH_INTERVAL_S) return;

    const stats = getStats();
    const avgMs = this.#frames > 0 ? (this.#frameTimeSumS / this.#frames) * 1000 : 0;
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
