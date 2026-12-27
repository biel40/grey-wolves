import { Engine } from '@babylonjs/core/Engines/engine';
import type { Disposable } from '../core/lifecycle.ts';
import { clampRenderScale, DEFAULT_RENDER_SCALE } from '../core/visualSettings.ts';

export interface RenderEngineOptions {
  /** Upper bound for devicePixelRatio (performance budget: "limitar pixel ratio"). */
  readonly maxPixelRatio: number;
  /** Internal 3D resolution multiplier in [0.5, 1] applied on top of the DPR cap. */
  readonly renderScale?: number;
  readonly antialias: boolean;
}

export const DEFAULT_RENDER_ENGINE_OPTIONS: RenderEngineOptions = Object.freeze({
  maxPixelRatio: 1.5,
  renderScale: DEFAULT_RENDER_SCALE,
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
  #renderScale: number;
  readonly #resizeObserver: ResizeObserver | null;
  #resizeAfterMs = 0;
  #width = 0;
  #height = 0;
  readonly #onWindowResize = (): void => {
    // Embedded previews can briefly switch viewport size while capturing a frame.
    this.#resizeAfterMs = performance.now() + 80;
  };
  readonly #flushResize = (): void => {
    if (this.#resizeAfterMs && performance.now() >= this.#resizeAfterMs) this.resize();
  };

  constructor(
    canvas: HTMLCanvasElement,
    options: RenderEngineOptions = DEFAULT_RENDER_ENGINE_OPTIONS,
  ) {
    this.#canvas = canvas;
    this.#maxPixelRatio = options.maxPixelRatio;
    this.#renderScale = clampRenderScale(options.renderScale);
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

    // Changing the backing store clears WebGL. Only do it in a frame that will redraw it.
    this.engine.onBeginFrameObservable.add(this.#flushResize);
    if (typeof ResizeObserver === 'function') {
      this.#resizeObserver = new ResizeObserver(this.#onWindowResize);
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

  /** Updates the internal resolution scale multiplier in [0.5, 1] and resizes. */
  setRenderScale(renderScale: number): void {
    const next = clampRenderScale(renderScale);
    if (this.#renderScale === next) return;
    this.#renderScale = next;
    this.resize();
  }

  /** Re-applies the capped pixel ratio and render scale, then resizes the drawing buffer. */
  resize(): void {
    this.#resizeAfterMs = 0;
    const width = this.#canvas.clientWidth;
    const height = this.#canvas.clientHeight;
    if (!width || !height) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const ratio = Math.max(0.5, Math.min(dpr, this.#maxPixelRatio) * this.#renderScale);
    const scaling = 1 / ratio;
    if (this.engine.getHardwareScalingLevel() !== scaling) {
      this.engine.setHardwareScalingLevel(scaling);
    } else if (width !== this.#width || height !== this.#height) {
      this.engine.resize();
    }
    this.#width = width;
    this.#height = height;
  }

  dispose(): void {
    this.#resizeObserver?.disconnect();
    window.removeEventListener('resize', this.#onWindowResize);
    this.engine.dispose();
  }
}
