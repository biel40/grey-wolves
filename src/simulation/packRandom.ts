/** Small seeded generator. Each commander and the net own one, so runs replay exactly. */
export class PackRandom {
  #state: number;
  constructor(seed: number) {
    this.#state = (seed ^ 0x9e3779b9) >>> 0;
    this.next();
  }
  next(): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let t = this.#state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /** Uniform in [-1, 1]. */
  signed(): number {
    return this.next() * 2 - 1;
  }
  between([low, high]: readonly [number, number]): number {
    return low + (high - low) * this.next();
  }
}

export function lerp([low, high]: readonly [number, number], t: number): number {
  return low + (high - low) * t;
}
