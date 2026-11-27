// Generates the provisional PWA icons as PNG files with no third-party dependencies.
// Usage: npm run icons   (writes into public/icons/)
// The design mirrors public/favicon.svg: steel background, sea band, brass submarine silhouette.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');

const SKY = [0x1b, 0x25, 0x2b];
const SEA = [0x26, 0x33, 0x3a];
const LINE = [0x93, 0xa5, 0xad];
const BRASS = [0xd6, 0xbd, 0x7f];

/** Shape test in a 64x64 design space; returns an RGB triple. */
function shade(x, y, { safeZoneScale }) {
  // Maskable icons keep the motif inside the central 80% safe zone.
  const s = safeZoneScale;
  const u = (x - 32) / s + 32;
  const v = (y - 32) / s + 32;
  // Submarine hull: ellipse-ish arc above the waterline at v=36.
  const hullTop = 36 - 6 * Math.sqrt(Math.max(0, 1 - ((u - 32) / 24) ** 2));
  const inHull = u >= 8 && u <= 56 && v >= hullTop && v <= 36;
  const inTower = u >= 26 && u <= 36 && v >= 21 && v <= 31;
  const inMast = u >= 32 && u <= 34 && v >= 13 && v <= 22;
  if (inHull || inTower || inMast) return BRASS;
  if (Math.abs(v - 36) <= 0.75) return LINE;
  return v > 36 ? SEA : SKY;
}

function render(size, { rounded, safeZoneScale }) {
  const samples = 4; // 4x4 supersampling for anti-aliasing
  const pixels = Buffer.alloc(size * size * 4);
  const radius = rounded ? 12 : 0;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const x = ((px + (sx + 0.5) / samples) / size) * 64;
          const y = ((py + (sy + 0.5) / samples) / size) * 64;
          if (radius > 0) {
            const cx = Math.min(Math.max(x, radius), 64 - radius);
            const cy = Math.min(Math.max(y, radius), 64 - radius);
            if ((x - cx) ** 2 + (y - cy) ** 2 > radius ** 2) continue;
          }
          const [cr, cg, cb] = shade(x, y, { safeZoneScale });
          r += cr;
          g += cg;
          b += cb;
          a += 255;
        }
      }
      const n = samples * samples;
      const i = (py * size + px) * 4;
      const coverage = a / n / 255;
      pixels[i] = coverage > 0 ? Math.round(r / n / coverage) : 0;
      pixels[i + 1] = coverage > 0 ? Math.round(g / n / coverage) : 0;
      pixels[i + 2] = coverage > 0 ? Math.round(b / n / coverage) : 0;
      pixels[i + 3] = Math.round(a / n);
    }
  }
  return pixels;
}

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const ICONS = [
  { file: 'icon-192.png', size: 192, rounded: true, safeZoneScale: 1 },
  { file: 'icon-512.png', size: 512, rounded: true, safeZoneScale: 1 },
  { file: 'icon-maskable-512.png', size: 512, rounded: false, safeZoneScale: 0.78 },
  { file: 'apple-touch-icon-180.png', size: 180, rounded: false, safeZoneScale: 0.9 },
];

mkdirSync(OUT_DIR, { recursive: true });
for (const icon of ICONS) {
  const png = encodePng(icon.size, render(icon.size, icon));
  writeFileSync(join(OUT_DIR, icon.file), png);
  console.info(`wrote public/icons/${icon.file} (${png.length} bytes)`);
}
