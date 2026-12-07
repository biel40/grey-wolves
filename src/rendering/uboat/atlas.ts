import { STERN_TIP_Z, TYPE_VIIC_DIMENSIONS, type Side } from './typeVIIC.ts';

/**
 * Texture layout shared by the geometry (UVs) and the procedural texture generator.
 *
 * Paint atlas (one square texture set, one material):
 *   v 0.00-0.25  port hull side (u along the length, v along the girth from the keel)
 *   v 0.25-0.50  starboard hull side
 *   v 0.50-0.75  conning tower outer skin (u around the plan outline, v up)
 *   v 0.75-1.00  u 0-0.25 generic upper paint, u 0.25-0.50 lower anti-fouling hull paint
 *                (rudders, planes, struts, stern fairing), u 0.5-0.75 dark-painted metal
 *                (hatches, steel deck ends), u 0.75-1 weathered upper paint (gun, fittings)
 * Fittings palette (second small texture, one material): solid swatches for metals,
 * porcelain, rubber and glass.
 */
export interface AtlasRegion {
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
  /** Maps a 0..1 position inside the region (clamped) to atlas UV. */
  uv(a: number, b: number): [number, number];
  /** Inverse of `uv` (unclamped): atlas UV -> 0..1 position inside the region. */
  inv(u: number, v: number): [number, number];
}

/** Half a texel of padding at 2048 px keeps bilinear/mip sampling inside a region. */
const PAD = 2 / 2048;

function region(u0: number, v0: number, u1: number, v1: number): AtlasRegion {
  const a0 = u0 + PAD;
  const a1 = u1 - PAD;
  const b0 = v0 + PAD;
  const b1 = v1 - PAD;
  return {
    u0,
    v0,
    u1,
    v1,
    uv: (a: number, b: number): [number, number] => [
      a0 + Math.min(1, Math.max(0, a)) * (a1 - a0),
      b0 + Math.min(1, Math.max(0, b)) * (b1 - b0),
    ],
    inv: (u: number, v: number): [number, number] => [(u - a0) / (a1 - a0), (v - b0) / (b1 - b0)],
  };
}

export const ATLAS = Object.freeze({
  hullPort: region(0, 0, 1, 0.25),
  hullStarboard: region(0, 0.25, 1, 0.5),
  tower: region(0, 0.5, 1, 0.75),
  genericPaint: region(0, 0.75, 0.25, 1),
  lowerHullPaint: region(0.25, 0.75, 0.5, 1),
  darkPaint: region(0.5, 0.75, 0.75, 1),
  weatheredPaint: region(0.75, 0.75, 1, 1),
});

/** Girth (keel centreline to deck margin) covered by a hull band, metres. */
export const HULL_GIRTH_M = 10.2;
/** Tower skin height covered by the tower band (deck to wind deflector), metres. */
export const TOWER_UV_BASE_Y = 1.0;
export const TOWER_UV_HEIGHT_M = 4.3;

export function hullUv(side: Side, stationZ: number, arcLength: number): [number, number] {
  const a = (stationZ - STERN_TIP_Z) / TYPE_VIIC_DIMENSIONS.lengthOverallM;
  const b = arcLength / HULL_GIRTH_M;
  return (side === 'port' ? ATLAS.hullPort : ATLAS.hullStarboard).uv(a, b);
}

export function towerUv(perimeter01: number, y: number): [number, number] {
  return ATLAS.tower.uv(perimeter01, (y - TOWER_UV_BASE_Y) / TOWER_UV_HEIGHT_M);
}

/**
 * Box projection into a generic region: picks the two axes across the dominant normal,
 * `spanM` metres map to the full region; `offset` decorrelates parts.
 */
export function boxUv(r: AtlasRegion, spanM: number, offset = 0) {
  return (
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
  ): [number, number] => {
    const ax = Math.abs(nx);
    const ay = Math.abs(ny);
    const az = Math.abs(nz);
    let a: number;
    let b: number;
    if (ax >= ay && ax >= az) {
      a = pz;
      b = py;
    } else if (ay >= az) {
      a = px;
      b = pz;
    } else {
      a = px;
      b = py;
    }
    return r.uv(0.5 + (a + offset) / spanM, 0.5 + (b + offset * 0.37) / spanM);
  };
}

// ---------------------------------------------------------------------------
// Fittings palette: an 8 x 8 grid of solid swatches.
// ---------------------------------------------------------------------------

export const PALETTE_GRID = 8;

export interface Swatch {
  readonly cell: number;
  /** sRGB 0-255. */
  readonly color: readonly [number, number, number];
  readonly roughness: number;
  readonly metallic: number;
}

export const SWATCHES = Object.freeze({
  /** Parkerized & oiled Krupp naval steel: 8.8 cm / 2 cm gun barrel and breech. */
  gunSteel: { cell: 0, color: [98, 104, 110], roughness: 0.36, metallic: 0.84 },
  /** Galvanised wire rope (jumping wires, railing wires). */
  wireRope: { cell: 1, color: [128, 132, 134], roughness: 0.48, metallic: 0.8 },
  /** Sea-dulled warm olive-bronze fittings (guide rails, gun cradle, gear rings). */
  bronze: { cell: 2, color: [162, 122, 74], roughness: 0.44, metallic: 0.88 },
  /** Brown-glazed porcelain insulators. */
  porcelain: { cell: 3, color: [126, 78, 52], roughness: 0.22, metallic: 0 },
  rubber: { cell: 4, color: [48, 50, 52], roughness: 0.88, metallic: 0 },
  /** Periscope and UZO optics. */
  glass: { cell: 5, color: [24, 34, 40], roughness: 0.06, metallic: 0.2 },
  /** Periscope tubes: polished, then salt-dulled steel. */
  periscopeSteel: { cell: 6, color: [176, 180, 184], roughness: 0.26, metallic: 0.94 },
  /** Railings, stanchions and small fittings in weathered naval grey. */
  greyPaint: { cell: 7, color: [152, 162, 168], roughness: 0.56, metallic: 0 },
  blackPaint: { cell: 8, color: [62, 65, 68], roughness: 0.58, metallic: 0 },
  /** Exposed bare steel at wear points (net cutter teeth, bollard tops). */
  bareSteel: { cell: 9, color: [148, 148, 144], roughness: 0.46, metallic: 0.88 },
  /** Navigation light lenses (red/green) appear dark by day. */
  lensRed: { cell: 10, color: [112, 24, 22], roughness: 0.1, metallic: 0 },
  lensGreen: { cell: 11, color: [24, 86, 38], roughness: 0.1, metallic: 0 },
  /** Treated wood (seats, gratings) where it is cheaper than the deck material. */
  darkWood: { cell: 12, color: [84, 72, 60], roughness: 0.78, metallic: 0 },
  /** Rust-stained steel for the lower net cutter and anchor. */
  rustySteel: { cell: 13, color: [118, 78, 56], roughness: 0.76, metallic: 0.3 },
  /** Weathered light-brown wood planks (Wintergarten bench seats). */
  benchWood: { cell: 14, color: [156, 138, 112], roughness: 0.8, metallic: 0 },
  /** Polished naval brass (bridge target-bearing repeater / compass dial). */
  brass: { cell: 15, color: [208, 172, 86], roughness: 0.28, metallic: 0.94 },
  /** Orange-red painted canvas lifebuoy mounted on the aft tower cheek. */
  lifebuoyOrange: { cell: 16, color: [196, 82, 48], roughness: 0.66, metallic: 0 },
  /** Dark perforated steel grating (Wintergarten deck and shoulder vents). */
  gratingDark: { cell: 17, color: [74, 79, 84], roughness: 0.68, metallic: 0.52 },
  /** Off-white canvas securing straps on the lifebuoy. */
  canvasWhite: { cell: 18, color: [204, 200, 192], roughness: 0.84, metallic: 0 },
  /**
   * Manganese-bronze screws after months at sea: brown tarnish, verdigris and dark oxide
   * mottling, salt specks; only the flow-scoured blade faces keep a dull metallic sheen.
   */
  propellerBronze: { cell: 19, color: [124, 90, 58], roughness: 0.6, metallic: 0.62 },
} satisfies Record<string, Swatch>);

export type SwatchName = keyof typeof SWATCHES;

/** UV in the middle of a swatch (all vertices of a part share it). */
export function swatchUv(name: SwatchName): [number, number] {
  const cell = SWATCHES[name].cell;
  const cx = cell % PALETTE_GRID;
  const cy = Math.floor(cell / PALETTE_GRID);
  return [(cx + 0.5) / PALETTE_GRID, (cy + 0.5) / PALETTE_GRID];
}
