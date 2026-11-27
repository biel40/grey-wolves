import type { FrameScheduler } from '../../src/core/gameLoop.ts';

/** Manually driven requestAnimationFrame replacement. */
export class FakeScheduler implements FrameScheduler {
  #nextHandle = 1;
  #pending = new Map<number, (timeMs: number) => void>();
  nowMs = 0;
  requests = 0;
  cancels = 0;

  request(callback: (timeMs: number) => void): number {
    const handle = this.#nextHandle++;
    this.#pending.set(handle, callback);
    this.requests++;
    return handle;
  }

  cancel(handle: number): void {
    if (this.#pending.delete(handle)) this.cancels++;
  }

  get pendingCount(): number {
    return this.#pending.size;
  }

  /** Advances time and runs the callbacks that were pending at that moment. */
  frame(deltaMs: number): void {
    this.nowMs += deltaMs;
    const callbacks = [...this.#pending.values()];
    this.#pending.clear();
    for (const callback of callbacks) callback(this.nowMs);
  }

  /** Runs `count` frames of `deltaMs` each. */
  frames(count: number, deltaMs: number): void {
    for (let i = 0; i < count; i++) this.frame(deltaMs);
  }
}
