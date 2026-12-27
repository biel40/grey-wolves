/**
 * Broad phase shared by hull contacts and collision avoidance: circles sorted along X. The
 * order survives between ticks, so the insertion sort is close to linear for a sailing fleet.
 */
export class FleetIndex {
  #count = 0;
  #x = new Float64Array(0);
  #z = new Float64Array(0);
  #r = new Float64Array(0);
  #maxRadius = 0;
  #order: number[] = [];

  /** Starts a new set of `count` circles; fill it with `set` and then call `sort`. */
  begin(count: number): void {
    if (this.#x.length < count) {
      this.#x = new Float64Array(count * 2);
      this.#z = new Float64Array(count * 2);
      this.#r = new Float64Array(count * 2);
    }
    if (count !== this.#count) {
      this.#order.length = count;
      for (let i = 0; i < count; i++) this.#order[i] = i;
    }
    this.#count = count;
    this.#maxRadius = 0;
  }

  set(i: number, x: number, z: number, radiusM: number): void {
    this.#x[i] = x;
    this.#z[i] = z;
    this.#r[i] = radiusM;
    if (radiusM > this.#maxRadius) this.#maxRadius = radiusM;
  }

  sort(): void {
    const order = this.#order;
    const x = this.#x;
    for (let i = 1; i < order.length; i++) {
      const item = order[i]!;
      let j = i - 1;
      while (j >= 0 && (x[order[j]!]! > x[item]! || (x[order[j]!] === x[item] && order[j]! > item)))
        order[j + 1] = order[j--]!;
      order[j + 1] = item;
    }
  }

  /** Writes overlapping circle pairs as consecutive indices into `out`; returns the pair count. */
  pairs(out: number[]): number {
    let n = 0;
    const order = this.#order;
    for (let a = 0; a < order.length; a++) {
      const i = order[a]!;
      const reach = this.#x[i]! + this.#r[i]! + this.#maxRadius;
      for (let b = a + 1; b < order.length; b++) {
        const j = order[b]!;
        if (this.#x[j]! > reach) break;
        const dx = this.#x[j]! - this.#x[i]!;
        const dz = this.#z[j]! - this.#z[i]!;
        const r = this.#r[i]! + this.#r[j]!;
        if (dx * dx + dz * dz > r * r) continue;
        out[n * 2] = Math.min(i, j);
        out[n * 2 + 1] = Math.max(i, j);
        n++;
      }
    }
    return n;
  }

  /** Writes the circles touching a query circle into `out` in input order; returns the count. */
  query(x: number, z: number, radiusM: number, out: number[]): number {
    const order = this.#order;
    const from = x - radiusM - this.#maxRadius;
    let lo = 0;
    let hi = order.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.#x[order[mid]!]! < from) lo = mid + 1;
      else hi = mid;
    }
    out.length = 0;
    for (; lo < order.length; lo++) {
      const i = order[lo]!;
      if (this.#x[i]! > x + radiusM + this.#maxRadius) break;
      const dx = this.#x[i]! - x;
      const dz = this.#z[i]! - z;
      const r = this.#r[i]! + radiusM;
      if (dx * dx + dz * dz <= r * r) out.push(i);
    }
    out.sort((p, q) => p - q);
    return out.length;
  }
}
