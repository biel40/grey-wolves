/**
 * Deterministic, tileable procedural textures generated on the CPU once at load.
 * No network and no image assets are required (AC-06). Pure functions: testable in Node.
 */

/** Small deterministic PRNG (mulberry32). */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = (t: number): number => t * t * (3 - 2 * t);

/**
 * Fractal value noise on a `size` x `size` grid that wraps seamlessly on both axes.
 * Returns heights in [0, 1].
 */
export function generateTileableHeightField(
  size: number,
  seed: number,
  octaves = 4,
  baseCells = 4,
): Float32Array {
  const rng = createRng(seed);
  const field = new Float32Array(size * size);
  let amplitude = 1;
  let totalAmplitude = 0;
  for (let octave = 0; octave < octaves; octave++) {
    const cells = baseCells << octave;
    const lattice = new Float32Array(cells * cells);
    for (let i = 0; i < lattice.length; i++) lattice[i] = rng();
    const at = (cx: number, cy: number): number =>
      lattice[(cy % cells) * cells + (cx % cells)] ?? 0;
    for (let y = 0; y < size; y++) {
      const fy = (y / size) * cells;
      const y0 = Math.floor(fy);
      const ty = smooth(fy - y0);
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * cells;
        const x0 = Math.floor(fx);
        const tx = smooth(fx - x0);
        const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx;
        const bottom = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx;
        const index = y * size + x;
        field[index] = (field[index] ?? 0) + (top + (bottom - top) * ty) * amplitude;
      }
    }
    totalAmplitude += amplitude;
    amplitude *= 0.5;
  }
  for (let i = 0; i < field.length; i++) field[i] = (field[i] ?? 0) / totalAmplitude;
  return field;
}

/**
 * Converts a wrapping height field into an RGBA8 tangent-space normal map.
 * When `alphaFromHeight` is true, stores the normalized height in the alpha channel.
 */
export function heightFieldToNormalMap(
  field: Float32Array,
  size: number,
  strength: number,
  alphaFromHeight = false,
): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  const h = (x: number, y: number): number =>
    field[((y + size) % size) * size + ((x + size) % size)] ?? 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (h(x + 1, y) - h(x - 1, y)) * strength;
      const dy = (h(x, y + 1) - h(x, y - 1)) * strength;
      const length = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      out[i] = Math.round(((-dx / length) * 0.5 + 0.5) * 255);
      out[i + 1] = Math.round(((-dy / length) * 0.5 + 0.5) * 255);
      out[i + 2] = Math.round(((1 / length) * 0.5 + 0.5) * 255);
      out[i + 3] = alphaFromHeight
        ? Math.round(Math.min(1, Math.max(0, field[y * size + x] ?? 0)) * 255)
        : 255;
    }
  }
  return out;
}

/** Maps a height field to an RGBA8 colour ramp between two colours (0..1 components). */
export function heightFieldToColorMap(
  field: Float32Array,
  low: readonly [number, number, number],
  high: readonly [number, number, number],
): Uint8Array {
  const out = new Uint8Array(field.length * 4);
  for (let i = 0; i < field.length; i++) {
    const t = field[i] ?? 0;
    out[i * 4] = Math.round((low[0] + (high[0] - low[0]) * t) * 255);
    out[i * 4 + 1] = Math.round((low[1] + (high[1] - low[1]) * t) * 255);
    out[i * 4 + 2] = Math.round((low[2] + (high[2] - low[2]) * t) * 255);
    out[i * 4 + 3] = 255;
  }
  return out;
}
