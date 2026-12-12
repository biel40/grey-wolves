// Near side, in disc radii from the centre, north up. The same RGBA plate serves
// the sky dome and the low-quality title canvas.
export const MOON_SIZE = 256;
let plate: Uint8Array | undefined;

const seas = [
  [-0.31, -0.41, 0.32, 0.29], // Imbrium
  [-0.62, -0.16, 0.22, 0.43], // Procellarum
  [-0.48, 0.12, 0.24, 0.16],
  [-0.3, 0.22, 0.23, 0.13],
  [-0.52, 0.36, 0.13, 0.13],
  [0.19, -0.32, 0.19, 0.2], // Serenitatis
  [0.39, -0.09, 0.23, 0.18], // Tranquillitatis
  [0.7, -0.27, 0.12, 0.13],
  [0.64, 0.1, 0.13, 0.19],
  [0.44, 0.23, 0.11, 0.1],
  [-0.06, -0.75, 0.41, 0.056],
] as const;

function grain(x: number, y: number): number {
  const h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  return Math.imul(h ^ (h >>> 13), 1274126177) / 2147483648;
}

function noise(x: number, y: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const u = x - i;
  const v = y - j;
  return (
    (1 - v) * ((1 - u) * grain(i, j) + u * grain(i + 1, j)) +
    v * ((1 - u) * grain(i, j + 1) + u * grain(i + 1, j + 1))
  );
}

function ejecta(x: number, y: number, roughness: number): number {
  const distance = Math.sqrt(x * x + y * y);
  const angle = Math.atan2(y, x);
  const rays = Math.max(0, Math.cos(13 * angle + 2 * Math.sin(5 * angle) + roughness));
  return (
    Math.max(0, 1 - distance * 1.6) * (0.05 + 0.15 * rays ** 8) +
    0.25 * Math.max(0, 1 - distance * 28)
  );
}

export function moonPixels(): Uint8Array {
  if (plate) return plate;
  const pixels = new Uint8ClampedArray(MOON_SIZE ** 2 * 4);
  for (let j = 0; j < MOON_SIZE; j++) {
    for (let i = 0; i < MOON_SIZE; i++) {
      const x = (2 * i + 1) / MOON_SIZE - 1;
      const y = (2 * j + 1) / MOON_SIZE - 1;
      const r = Math.sqrt(x * x + y * y);
      const z = Math.sqrt(Math.max(0, 1 - r * r));
      const fine = grain(i, j);
      const rock = noise(x * 18, y * 18) + 0.55 * noise(x * 43, y * 43) + 0.32 * fine;
      let basin = 2;
      for (const [cx, cy, w, h] of seas) {
        basin = Math.min(basin, ((x - cx) / w) ** 2 + ((y - cy) / h) ** 2);
      }
      const coast = basin + 0.48 * rock + 0.5 * noise(x * 8, y * 8);
      const sea = Math.max(0, Math.min(1, (1.36 - coast) * 1.45));
      const rays = ejecta(x + 0.17, y - 0.69, rock) + ejecta(x + 0.34, y + 0.16, rock) * 0.84;
      const light =
        0.81 + 0.16 * z - 0.046 * x - 0.036 * y - 0.23 * sea + 0.051 * rock + 0.037 * fine + rays;
      const k = (j * MOON_SIZE + i) * 4;
      pixels[k] = 245 * light - 9 * sea;
      pixels[k + 1] = 252 * light;
      pixels[k + 2] = 246 * light + 14 + 8 * sea;
      pixels[k + 3] = 255 * (((1 - r) * MOON_SIZE) / 2 + 0.5);
    }
  }
  plate = new Uint8Array(pixels.buffer);
  return plate;
}
