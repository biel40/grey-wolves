import { Engine } from '@babylonjs/core/Engines/engine';
import type { Disposable } from '../core/lifecycle.ts';

export interface RenderEngineOptions {
  /** Upper bound for devicePixelRatio (performance budget: "limitar pixel ratio"). */
  readonly maxPixelRatio: number;
  readonly antialias: boolean;
}

export const DEFAULT_RENDER_ENGINE_OPTIONS: RenderEngineOptions = Object.freeze({
  maxPixelRatio: 1.5,
  antialias: true,
});

export class WebGLUnavailableError extends Error {
  constructor(cause?: unknown) {
    super('WebGL is not available on this device or browser.', { cause });
    this.name = 'WebGLUnavailableError';
  }
}

/**
 * Owns the Babylon engine (one WebGL context for the whole app lifetime, reused by
 * every game session) and keeps the drawing buffer matched to the canvas size.
 * Babylon's own render loop is never started: the GameLoop drives frames.
 */
export class RenderEngine implements Disposable {
  readonly engine: Engine;
  readonly #canvas: HTMLCanvasElement;
  #maxPixelRatio: number;
  readonly #resizeObserver: ResizeObserver | null;
  readonly #onWindowResize = (): void => this.resize();

  constructor(
    canvas: HTMLCanvasElement,
    options: RenderEngineOptions = DEFAULT_RENDER_ENGINE_OPTIONS,
  ) {
    this.#canvas = canvas;
    this.#maxPixelRatio = options.maxPixelRatio;
    try {
      this.engine = new Engine(
        canvas,
        options.antialias,
        {
          powerPreference: 'high-performance',
          stencil: false,
          preserveDrawingBuffer: false,
          premultipliedAlpha: false,
          doNotHandleContextLost: false,
        },
        false,
      );
    } catch (error) {
      throw new WebGLUnavailableError(error);
    }

    if (typeof ResizeObserver === 'function') {
      this.#resizeObserver = new ResizeObserver(() => this.resize());
      this.#resizeObserver.observe(canvas);
    } else {
      this.#resizeObserver = null;
      window.addEventListener('resize', this.#onWindowResize);
    }
    this.resize();
  }

  get webGLVersion(): number {
    return this.engine.webGLVersion;
  }

  get gpuDescription(): string {
    try {
      const info = this.engine.getGlInfo();
      return `${info.renderer} (${info.vendor})`;
    } catch {
      return 'unknown';
    }
  }

  /** Updates the pixel ratio cap (e.g. when graphics quality changes) and resizes. */
  setMaxPixelRatio(maxPixelRatio: number): void {
    if (this.#maxPixelRatio === maxPixelRatio) return;
    this.#maxPixelRatio = maxPixelRatio;
    this.resize();
  }

  /** Re-applies the capped pixel ratio and resizes the drawing buffer. */
  resize(): void {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const ratio = Math.min(dpr, this.#maxPixelRatio);
    const scaling = 1 / ratio;
    if (this.engine.getHardwareScalingLevel() !== scaling) {
      this.engine.setHardwareScalingLevel(scaling);
    }
    if (this.#canvas.clientWidth > 0 && this.#canvas.clientHeight > 0) this.engine.resize();
  }

  dispose(): void {
    this.#resizeObserver?.disconnect();
    window.removeEventListener('resize', this.#onWindowResize);
    this.engine.dispose();
  }
}
