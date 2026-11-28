/** Abstraction over requestAnimationFrame so the loop can be driven deterministically in tests. */
export interface FrameScheduler {
  request(callback: (timeMs: number) => void): number;
  cancel(handle: number): void;
}

export const browserFrameScheduler: FrameScheduler = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (handle) => cancelAnimationFrame(handle),
};

export interface GameLoopOptions {
  /** Fixed simulation step in seconds (brief suggests 1/30). */
  readonly fixedDtS: number;
  /** Real elapsed time per frame is clamped to this; prevents time jumps after stalls. */
  readonly maxFrameDtS: number;
  /** Catch-up limit: beyond this many ticks in one frame the backlog is dropped. */
  readonly maxStepsPerFrame: number;
}

export interface GameLoopCallbacks {
  /** One fixed simulation step. */
  tick(dtS: number): void;
  /**
   * Render callback, once per animation frame. `alpha` in [0, 1) is the fraction
   * of a fixed step elapsed since the last tick, for interpolation.
   */
  frame(alpha: number, frameDtS: number): void;
  /** Called if a callback throws; the loop is already stopped at that point. */
  error?(error: unknown): void;
}

export const DEFAULT_LOOP_OPTIONS: GameLoopOptions = Object.freeze({
  fixedDtS: 1 / 30,
  maxFrameDtS: 0.25,
  maxStepsPerFrame: 8,
});

/**
 * Fixed-timestep loop with interpolated rendering ("fix your timestep").
 * Owns exactly one pending animation frame at most, so start() is idempotent and
 * stop() leaves nothing scheduled.
 */
export class GameLoop {
  readonly options: GameLoopOptions;
  readonly #callbacks: GameLoopCallbacks;
  readonly #scheduler: FrameScheduler;
  #handle: number | null = null;
  #running = false;
  #lastTimeMs: number | null = null;
  #accumulatorS = 0;
  #droppedSteps = 0;
  #timeScale = 1;

  constructor(
    callbacks: GameLoopCallbacks,
    scheduler: FrameScheduler = browserFrameScheduler,
    options: Partial<GameLoopOptions> = {},
  ) {
    this.options = { ...DEFAULT_LOOP_OPTIONS, ...options };
    if (!(this.options.fixedDtS > 0)) throw new RangeError('fixedDtS must be > 0');
    this.#callbacks = callbacks;
    this.#scheduler = scheduler;
  }

  get running(): boolean {
    return this.#running;
  }

  /** Simulated seconds per real second (time compression); 1 = real time. */
  get timeScale(): number {
    return this.#timeScale;
  }

  /**
   * Sets time compression. Real frame time is multiplied by `scale` and the catch-up limit
   * grows with it, so each frame runs proportionally more fixed ticks (the step is unchanged).
   */
  setTimeScale(scale: number): void {
    if (!(scale > 0) || !Number.isFinite(scale)) throw new RangeError('timeScale must be > 0');
    this.#timeScale = scale;
  }

  /** Ticks discarded by the catch-up limit since start (diagnostics). */
  get droppedSteps(): number {
    return this.#droppedSteps;
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.resetClock();
    this.#schedule();
  }

  stop(): void {
    this.#running = false;
    if (this.#handle !== null) {
      this.#scheduler.cancel(this.#handle);
      this.#handle = null;
    }
  }

  /** Forget the last timestamp so the next frame does not see the gap (e.g. tab was hidden). */
  resetClock(): void {
    this.#lastTimeMs = null;
    this.#accumulatorS = 0;
  }

  #schedule(): void {
    if (this.#running && this.#handle === null) {
      this.#handle = this.#scheduler.request(this.#onFrame);
    }
  }

  readonly #onFrame = (timeMs: number): void => {
    this.#handle = null;
    if (!this.#running) return;
    try {
      this.#advance(timeMs);
    } catch (error) {
      this.stop();
      if (this.#callbacks.error) this.#callbacks.error(error);
      else throw error;
      return;
    }
    this.#schedule();
  };

  #advance(timeMs: number): void {
    const { fixedDtS, maxFrameDtS, maxStepsPerFrame } = this.options;
    let frameDtS = this.#lastTimeMs === null ? 0 : (timeMs - this.#lastTimeMs) / 1000;
    this.#lastTimeMs = timeMs;
    if (!(frameDtS > 0)) frameDtS = 0;
    else if (frameDtS > maxFrameDtS) frameDtS = maxFrameDtS;

    this.#accumulatorS += frameDtS * this.#timeScale;
    const stepLimit = Math.ceil(maxStepsPerFrame * this.#timeScale);
    let steps = 0;
    while (this.#accumulatorS >= fixedDtS) {
      if (steps >= stepLimit) {
        this.#droppedSteps += Math.floor(this.#accumulatorS / fixedDtS);
        this.#accumulatorS %= fixedDtS;
        break;
      }
      this.#callbacks.tick(fixedDtS);
      this.#accumulatorS -= fixedDtS;
      steps++;
      if (!this.#running) return;
    }
    this.#callbacks.frame(this.#accumulatorS / fixedDtS, frameDtS);
  }
}
