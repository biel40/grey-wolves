/**
 * Type VII C technical blueprint for the weapons station: a starboard elevation of the boat and,
 * aligned under it at the same scale, a longitudinal section of the pressure hull with the
 * armament compartments. Drawn in metres (model space of `typeVIIC.ts`: +z to the bow, +y up,
 * origin on the design waterline amidships) and projected to SVG units at 10 units per metre.
 *
 * Two layers that never mix:
 * - `.bp-art`: the historical drawing (desaturated beige hairlines on olive drab). Static.
 * - `.bp-ind`: the game's live indicators (tube loads, outer doors, reserve torpedoes, tube
 *   plates). Lamp colours, instrument type and leader lines, laid over the drawing without
 *   changing its outline.
 *
 * Sources, measurements and deviations: docs/TYPE_VIIC_REFERENCE.md#weapons-station-blueprint.
 */
import { t, type MessageKey } from '../i18n/index.ts';
import { svg } from './components.ts';

type Pt = readonly [z: number, y: number];

export type BlueprintTubeState = 'ready' | 'firing' | 'reloading' | 'empty' | 'disabled';
export type BlueprintDoorState = 'closed' | 'moving' | 'open' | 'locked';

export const BLUEPRINT_LAYOUT = Object.freeze({
  width: 800,
  height: 300,
  /** SVG units per metre. */
  scale: 10,
  /** SVG x of the midships station (z = 0). */
  originX: 400,
  /** SVG y of the design waterline in each view. */
  elevationY: 92,
  sectionY: 228,
});

function parsePoints(spec: string): readonly Pt[] {
  return spec.split(' ').map((pair) => {
    const [z, y] = pair.split(',').map(Number);
    return [z ?? 0, y ?? 0] as const;
  });
}

/**
 * Side outline, stern deck tip → bow → keel → stern. Sampled from the DTMB-fitted hull tables in
 * `typeVIIC.ts` (stem rake, keel rise, length), with the casing sheer of the period plans: the
 * bow rises ~0.7 m above the midships deck and the stern casing falls ~0.6 m.
 */
const HULL_DECK = parsePoints(
  '-33.47,0.36 -32.48,0.4 -31.49,0.48 -26.48,0.96 -25.49,1.03 -24.51,1.07 -12.21,1.15 8.45,1.15 ' +
    '14.36,1.2 17.55,1.26 21.74,1.38 29.74,1.68 33.3,1.85',
);
const HULL_BELOW = parsePoints(
  '33.3,1.85 33.52,1.72 33.55,1.4 33.43,0.95 33.17,0.5 32.83,0.0 32.5,-0.45 32.14,-0.9 ' +
    '31.7,-1.51 31.3,-2 30.95,-2.34 30.62,-2.62 30.32,-2.85 29.52,-3.36 28.81,-3.72 ' +
    '27.98,-4.03 27.22,-4.26 26.66,-4.38 25.71,-4.52 24.88,-4.61 24.19,-4.65 20.75,-4.74 ' +
    '-13.19,-4.74 -17.62,-4.66 -19.1,-4.58 -20.57,-4.47 -22.05,-4.31 -22.79,-4.21 -23.77,-4.02 ' +
    '-25,-3.72 -25.74,-3.5 -26.71,-3.14 -27.43,-2.84 -28.38,-2.36 -29.09,-2.09 -29.81,-1.9 ' +
    '-31.49,-1.59 -32.23,-1.42 -32.49,-1.32 -32.75,-1.17 -33.01,-0.97 -33.29,-0.68 -33.42,-0.13 ' +
    '-33.48,0.35 -33.47,0.36',
);

/** Saddle-tank seam as seen in profile (1:250 plan): aft tip, upper seam, forward tip, lower seam. */
const SADDLE_TANK_SEAM: readonly Pt[] = [
  [-19.3, -2.0],
  [-18.4, -1.45],
  [-17.4, -0.95],
  [-15.3, -0.25],
  [-12.3, 0.1],
  [-6.2, 0.28],
  [3, 0.32],
  [8, 0.25],
  [11.3, 0.0],
  [13.7, -0.5],
  [16.5, -1.15],
  [18.8, -1.7],
  [20.6, -2.15],
  [18.5, -2.55],
  [16, -3.0],
  [14.3, -3.3],
  [10.5, -3.62],
  [5, -3.76],
  [-6, -3.8],
  [-14, -3.78],
  [-17, -3.72],
  [-18.4, -3.4],
  [-19.0, -2.7],
];

/** Pressure hull in section (Skizzenbuch plate 5; 4.7 m diameter over a 0.55 m keel). */
const PRESSURE_HULL: readonly Pt[] = [
  [-24.6, -0.25],
  [-22, 0.05],
  [-20, 0.22],
  [-17, 0.42],
  [-15.05, 0.48],
  [-8, 0.51],
  [12.85, 0.51],
  [16, 0.45],
  [19.8, 0.3],
  [22.5, 0.18],
  [24.6, 0.02],
  [25.15, -0.4],
  [25.35, -1.2],
  [25.2, -2.0],
  [24.6, -2.6],
  [22, -3.35],
  [19.8, -3.75],
  [16, -4.02],
  [12.85, -4.17],
  [-8, -4.19],
  [-15.05, -4.08],
  [-18, -3.62],
  [-20, -3.12],
  [-22.5, -2.45],
  [-24.6, -1.92],
  [-25.05, -1.6],
  [-25.25, -1.05],
  [-25.05, -0.5],
];

/** Turm 0 bridge fairing in profile (`TOWER` / `TOWER_LEVELS` of the 3D model). */
const TOWER_PROFILE: readonly Pt[] = [
  [6.15, 1.15],
  [5.95, 1.35],
  [5.6, 2.85],
  [5.78, 2.9],
  [5.78, 2.99],
  [5.5, 3.02],
  [5.43, 3.35],
  [5.36, 4.2],
  [5.32, 4.86],
  [5.5, 4.98],
  [5.42, 5.03],
  [0.47, 4.86],
  [0.42, 3.05],
  [-2.26, 3.05],
  [-2.26, 2.92],
  [-2.05, 2.6],
  [-2.5, 1.15],
];

/** Pressure-hull frame 0 (aft end) and the 0.6 m frame spacing of the VII C manual. */
export const FRAME_ZERO_Z = -24.95;
export const FRAME_SPACING_M = 0.6;
export const frameZ = (frame: number): number => FRAME_ZERO_Z + frame * FRAME_SPACING_M;

/** Watertight / spherical bulkheads (manual, pressure-hull frames 16½, 29, 39, 50½, 63). */
export const BULKHEAD_FRAMES = Object.freeze([16.5, 29, 39, 50.5, 63] as const);

export const TORPEDO_LENGTH_M = 7.16;
export const TUBE_LENGTH_M = 7.55;

/**
 * Bow tubes I–IV: muzzles at the 3D model's bow doors (upper pair 29.55 m, lower 28.92 m).
 * The section separates each pair (port/starboard overlap in a true profile) by 0.5 m.
 */
export const BOW_TUBE_LAYOUT = Object.freeze([
  { muzzleZ: 29.55, y: -1.05 },
  { muzzleZ: 29.55, y: -1.55 },
  { muzzleZ: 28.92, y: -2.45 },
  { muzzleZ: 28.92, y: -2.95 },
] as const);

/** Stern tube V: muzzle at the 3D model's stern shutter (z −31.85 m), breech inside the hull. */
export const STERN_TUBE_LAYOUT = Object.freeze({ muzzleZ: -31.95, y: -1.62 });

/**
 * Bow reserve stowage, in the order the crew used it: two above the bow-room floor plates,
 * four below them, then the two pressure-tight containers under the upper deck (fore and aft).
 * The first slots empty first: with n torpedoes left, the last n slots are drawn loaded.
 */
export const RESERVE_STOWAGE: readonly { readonly tailZ: number; readonly y: number }[] =
  Object.freeze([
    { tailZ: 13.6, y: -1.05 },
    { tailZ: 13.6, y: -1.55 },
    { tailZ: 12.95, y: -2.3 },
    { tailZ: 12.95, y: -2.72 },
    { tailZ: 12.95, y: -3.14 },
    { tailZ: 12.95, y: -3.56 },
    { tailZ: 15.3, y: 0.92 },
    { tailZ: -22.95, y: 0.72 },
  ]);

/** 8.8 cm SK C/35 pedestal station (`DECK_GUN_Z`). */
export const DECK_GUN_Z = 8.2;

/** Exported so the tests can check the drawing against the 3D model tables. */
export const BLUEPRINT_GEOMETRY = Object.freeze({
  hullDeck: HULL_DECK,
  hullBelow: HULL_BELOW,
  saddleTank: SADDLE_TANK_SEAM,
  pressureHull: PRESSURE_HULL,
  tower: TOWER_PROFILE,
});

// ---------------------------------------------------------------------------
// Projection and path helpers (built once, at construction)
// ---------------------------------------------------------------------------

interface View {
  x(z: number): number;
  y(y: number): number;
}

const round = (v: number): number => Math.round(v * 10) / 10;

function view(originY: number): View {
  const { originX, scale } = BLUEPRINT_LAYOUT;
  return { x: (z) => round(originX + z * scale), y: (y) => round(originY - y * scale) };
}

function project(v: View, pts: readonly Pt[]): Array<[number, number]> {
  return pts.map(([z, y]) => [v.x(z), v.y(y)]);
}

function polyline(v: View, pts: readonly Pt[], close = false): string {
  const p = project(v, pts);
  return `M${p.map(([x, y]) => `${x} ${y}`).join('L')}${close ? 'Z' : ''}`;
}

/**
 * Smooth path through the points: tangents from the neighbours, Bezier handles a third of each
 * segment long, so long straight runs next to short curved ones never overshoot.
 */
function smooth(v: View, pts: readonly Pt[], close = false): string {
  const p = project(v, pts);
  const n = p.length;
  const at = (i: number): [number, number] =>
    p[close ? (i + n) % n : Math.max(0, Math.min(n - 1, i))]!;
  const tangent = (i: number): [number, number] => {
    const a = at(i - 1);
    const b = at(i + 1);
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    return [dx / len, dy / len];
  };
  let d = `M${p[0]![0]} ${p[0]![1]}`;
  const segments = close ? n : n - 1;
  for (let i = 0; i < segments; i++) {
    const a = at(i);
    const b = at(i + 1);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) / 3;
    const ta = tangent(i);
    const tb = tangent(i + 1);
    d +=
      `C${round(a[0] + ta[0] * len)} ${round(a[1] + ta[1] * len)} ` +
      `${round(b[0] - tb[0] * len)} ${round(b[1] - tb[1] * len)} ${b[0]} ${b[1]}`;
  }
  return close ? `${d}Z` : d;
}

function rect(v: View, z0: number, z1: number, y0: number, y1: number): string {
  return polyline(
    v,
    [
      [z0, y0],
      [z1, y0],
      [z1, y1],
      [z0, y1],
    ],
    true,
  );
}

function line(v: View, a: Pt, b: Pt): string {
  return `M${v.x(a[0])} ${v.y(a[1])}L${v.x(b[0])} ${v.y(b[1])}`;
}

/** Torpedo silhouette, tail at `tailZ`, nose toward the bow (`dir` 1) or the stern (-1). */
function torpedo(v: View, tailZ: number, y: number, radius: number, dir: 1 | -1 = 1): string {
  const noseZ = tailZ + TORPEDO_LENGTH_M * dir;
  const r = radius;
  return (
    `M${v.x(tailZ)} ${v.y(y + r * 0.45)}` +
    `L${v.x(tailZ + 0.6 * dir)} ${v.y(y + r)}L${v.x(noseZ - 0.55 * dir)} ${v.y(y + r)}` +
    `Q${v.x(noseZ)} ${v.y(y + r)} ${v.x(noseZ)} ${v.y(y)}` +
    `Q${v.x(noseZ)} ${v.y(y - r)} ${v.x(noseZ - 0.55 * dir)} ${v.y(y - r)}` +
    `L${v.x(tailZ + 0.6 * dir)} ${v.y(y - r)}L${v.x(tailZ)} ${v.y(y - r * 0.45)}Z`
  );
}

/** Row of small rectangular openings (limber holes, flood slots) as one path. */
function slots(
  v: View,
  zs: readonly number[],
  y: (z: number) => number,
  w: number,
  h: number,
): string {
  return zs.map((z) => rect(v, z, z + w, y(z) - h / 2, y(z) + h / 2)).join('');
}

function range(from: number, to: number, step: number): number[] {
  const out: number[] = [];
  for (let z = from; z <= to + 1e-6; z += step) out.push(Math.round(z * 100) / 100);
  return out;
}

/** Deck height of the drawn outline at z (linear between outline points). */
function deckAt(z: number): number {
  for (let i = 1; i < HULL_DECK.length; i++) {
    const [z1, y1] = HULL_DECK[i]!;
    const [z0, y0] = HULL_DECK[i - 1]!;
    if (z <= z1) return y0 + ((y1 - y0) * (z - z0)) / Math.max(1e-6, z1 - z0);
  }
  return HULL_DECK[HULL_DECK.length - 1]![1];
}

type Parent = SVGElement;

function art(parent: Parent, d: string, cls = 'bp-line'): SVGPathElement {
  return svg('path', { d, class: cls }, parent);
}

function label(
  parent: Parent,
  x: number,
  y: number,
  text: string,
  cls: string,
  anchor = 'start',
): void {
  const el = svg('text', { x, y, class: cls, 'text-anchor': anchor }, parent);
  el.textContent = text;
}

// ---------------------------------------------------------------------------
// Historical drawing
// ---------------------------------------------------------------------------

function hullOutline(v: View): string {
  const deck = smooth(v, HULL_DECK);
  const below = smooth(v, HULL_BELOW).replace(/^M[^C]*/, '');
  return `${deck}${below}Z`;
}

function towerOutline(v: View): string {
  return polyline(v, TOWER_PROFILE, true);
}

function drawElevation(g: Parent): void {
  const v = view(BLUEPRINT_LAYOUT.elevationY);

  // Design waterline (dash-dot), under everything.
  art(g, line(v, [-34.6, 0], [34.6, 0]), 'bp-axis');

  art(g, hullOutline(v), 'bp-line bp-body');
  const fore = SADDLE_TANK_SEAM.findIndex(([z]) => z === 20.6);
  const upper = SADDLE_TANK_SEAM.slice(0, fore + 1);
  const lower = [...SADDLE_TANK_SEAM.slice(fore), SADDLE_TANK_SEAM[0]!];
  art(g, `${smooth(v, upper)}${smooth(v, lower).replace(/^M[^C]*/, '')}Z`, 'bp-line bp-tank');
  // Tank section seams.
  art(
    g,
    line(v, [-15.9, -0.4], [-15.9, -3.74]) +
      line(v, [-10.9, 0.16], [-10.9, -3.8]) +
      line(v, [4.45, 0.31], [4.45, -3.76]),
    'bp-fine',
  );
  // Flood slots low on the tanks, vent slots higher up.
  art(
    g,
    slots(v, [-0.6, 0.1, 0.8, 2.4, 3.1, 3.8], () => -3.58, 0.46, 0.16),
    'bp-fine',
  );
  art(
    g,
    slots(v, [-7.2, -6.5, -5.8, -5.1, 2.4, 3.1, 3.8], () => -1.85, 0.46, 0.16),
    'bp-fine',
  );
  // Limber holes along the casing (aft, forward double row) and bow flood openings.
  const casing = (drop: number) => (z: number) => deckAt(z) - drop;
  art(g, slots(v, range(-22.4, -10.8, 0.62), casing(0.52), 0.38, 0.08), 'bp-fine');
  art(g, slots(v, range(12.2, 23.4, 0.62), casing(0.5), 0.38, 0.08), 'bp-fine');
  art(g, slots(v, range(12.5, 22.6, 0.62), casing(0.68), 0.38, 0.08), 'bp-fine');
  art(
    g,
    slots(v, range(22.3, 25.9, 0.55), (z) => -3.25 - (z - 22.3) * 0.08, 0.34, 0.16),
    'bp-fine',
  );

  // Bow: torpedo outer shutters (upper and lower pair), anchor pocket, bow planes.
  art(
    g,
    polyline(
      v,
      [
        [29.65, -1.0],
        [31.08, -1.0],
        [30.9, -1.7],
        [29.65, -1.7],
      ],
      true,
    ) +
      polyline(
        v,
        [
          [29.35, -2.36],
          [30.72, -2.36],
          [30.45, -3.04],
          [29.35, -3.04],
        ],
        true,
      ),
    'bp-fine',
  );
  svg('ellipse', { cx: v.x(30.45), cy: v.y(0.45), rx: 4.2, ry: 3, class: 'bp-fine' }, g);
  art(
    g,
    smooth(
      v,
      [
        [26.6, -3.05],
        [27.15, -2.97],
        [27.75, -3.05],
        [27.15, -3.13],
      ],
      true,
    ),
    'bp-line',
  );

  // Stern: tube fairing and muzzle, skeg, propeller, stern plane, rudder.
  art(
    g,
    smooth(v, [
      [-28.9, -2.05],
      [-30.6, -2.08],
      [-31.9, -2.08],
      [-32.15, -1.75],
      [-31.95, -1.45],
    ]),
    'bp-line',
  );
  art(g, line(v, [-32.05, -2.03], [-32.05, -1.46]), 'bp-fine');
  art(
    g,
    polyline(v, [
      [-27.2, -2.9],
      [-28.3, -3.84],
      [-31.55, -3.84],
    ]),
    'bp-line',
  );
  art(g, line(v, [-27.6, -2.62], [-28.9, -2.9]), 'bp-fine');
  art(
    g,
    smooth(
      v,
      [
        [-29.0, -2.21],
        [-28.84, -2.6],
        [-28.86, -3.3],
        [-29.0, -3.69],
        [-29.16, -3.3],
        [-29.16, -2.6],
      ],
      true,
    ),
    'bp-line',
  );
  svg(
    'ellipse',
    { cx: v.x(-29.0), cy: v.y(-2.95), rx: 2.4, ry: 2.2, class: 'bp-line bp-solid' },
    g,
  );
  art(
    g,
    smooth(
      v,
      [
        [-30.46, -2.95],
        [-29.95, -2.88],
        [-29.44, -2.95],
        [-29.95, -3.02],
      ],
      true,
    ),
    'bp-line',
  );
  art(
    g,
    polyline(
      v,
      [
        [-30.2, -1.6],
        [-31.45, -1.56],
        [-31.72, -1.8],
        [-31.72, -3.6],
        [-31.45, -3.74],
        [-30.2, -3.74],
      ],
      true,
    ),
    'bp-line',
  );

  // Turm 0 bridge: spray deflector ledge, Wintergarten rail and 2 cm Flak.
  art(g, towerOutline(v), 'bp-line bp-body');
  art(g, line(v, [5.6, 2.95], [0.6, 2.95]), 'bp-fine');
  art(
    g,
    line(v, [-2.2, 3.95], [0.42, 3.95]) +
      [-2.2, -1.55, -0.9, -0.25].map((z) => line(v, [z, 3.05], [z, 3.95])).join(''),
    'bp-fine',
  );
  art(
    g,
    line(v, [-0.78, 3.05], [-0.78, 3.55]) +
      rect(v, -1.05, -0.5, 3.55, 3.86) +
      line(v, [-0.6, 3.76], [-2.0, 4.16]),
    'bp-fine',
  );

  // Periscope standard, attack (aft) and sky (forward) periscopes, D/F loop.
  art(
    g,
    polyline(v, [
      [1.2, 4.86],
      [1.6, 5.4],
      [2.4, 5.42],
      [4.3, 5.08],
      [4.55, 4.86],
    ]),
    'bp-line',
  );
  art(
    g,
    rect(v, 1.93, 2.07, 5.42, 7.05) +
      polyline(v, [
        [1.93, 7.05],
        [1.96, 7.25],
        [2.04, 7.25],
        [2.07, 7.05],
      ]) +
      rect(v, 4.03, 4.17, 5.13, 6.4) +
      polyline(v, [
        [4.03, 6.4],
        [4.0, 6.55],
        [4.12, 6.62],
        [4.17, 6.4],
      ]),
    'bp-line',
  );
  art(g, line(v, [3.25, 5.3], [3.25, 5.45]), 'bp-fine');
  svg('circle', { cx: v.x(3.25), cy: v.y(5.75), r: 3, class: 'bp-fine' }, g);

  // 8.8 cm SK C/35: pedestal, carriage, recuperator and barrel.
  art(
    g,
    polyline(v, [
      [DECK_GUN_Z - 0.35, 1.15],
      [DECK_GUN_Z - 0.25, 1.75],
      [DECK_GUN_Z + 0.25, 1.75],
      [DECK_GUN_Z + 0.35, 1.15],
    ]) +
      rect(v, DECK_GUN_Z - 0.6, DECK_GUN_Z + 0.6, 1.75, 2.45) +
      rect(v, DECK_GUN_Z - 1.0, DECK_GUN_Z - 0.6, 1.98, 2.38) +
      rect(v, DECK_GUN_Z - 0.6, DECK_GUN_Z + 1.1, 2.33, 2.48) +
      polyline(
        v,
        [
          [DECK_GUN_Z + 0.6, 2.27],
          [DECK_GUN_Z + 2.75, 2.25],
          [DECK_GUN_Z + 2.75, 2.11],
          [DECK_GUN_Z + 0.6, 2.09],
        ],
        true,
      ) +
      rect(v, DECK_GUN_Z + 2.65, DECK_GUN_Z + 2.8, 2.08, 2.28),
    'bp-line',
  );

  // Net cutter (U 96 kept it in 1941) and the jumping wires with their porcelain insulators.
  const cutterPeak: Pt = [30.3, 3.1];
  art(g, polyline(v, [[27.75, deckAt(27.75)], cutterPeak, [33.45, 1.88]]), 'bp-line');
  const teeth: Pt[] = [];
  for (let i = 1; i < 6; i++) {
    const k = i / 6;
    const z = cutterPeak[0] + (33.45 - cutterPeak[0]) * k;
    const y = cutterPeak[1] + (1.88 - cutterPeak[1]) * k;
    teeth.push([z, y], [z - 0.12, y + 0.22]);
  }
  art(
    g,
    teeth
      .map((p, i) => (i % 2 === 0 ? `M${v.x(p[0])} ${v.y(p[1])}` : `L${v.x(p[0])} ${v.y(p[1])}`))
      .join(''),
    'bp-fine',
  );
  const sternPost: Pt = [-30.4, 2.6];
  art(
    g,
    polyline(v, [[-30.1, deckAt(-30.1)], sternPost]) +
      polyline(v, [[-30.7, deckAt(-30.7)], sternPost]),
    'bp-line',
  );
  art(g, line(v, [5.42, 5.03], cutterPeak) + line(v, [0.47, 4.92], sternPost), 'bp-wire');
  for (const [a, b] of [
    [[5.42, 5.03], cutterPeak],
    [cutterPeak, [5.42, 5.03]],
    [[0.47, 4.92], sternPost],
    [sternPost, [0.47, 4.92]],
  ] as const) {
    for (let k = 1; k <= 3; k++) {
      const s = 0.025 * k + 0.02;
      svg(
        'circle',
        {
          cx: v.x(a[0] + (b[0] - a[0]) * s),
          cy: v.y(a[1] + (b[1] - a[1]) * s),
          r: 0.9,
          class: 'bp-fine bp-solid',
        },
        g,
      );
    }
  }

  // Bollards.
  art(
    g,
    [-27.6, -21.2, 13.0, 13.7, 23.3, 23.9]
      .map((z) => rect(v, z, z + 0.22, deckAt(z), deckAt(z) + 0.24))
      .join(''),
    'bp-fine',
  );
}

function drawSection(g: Parent, hatchId: string, clipId: string): void {
  const v = view(BLUEPRINT_LAYOUT.sectionY);

  // Outer hull and bridge as phantom lines, then the pressure hull.
  art(g, hullOutline(v), 'bp-ghost');
  art(g, towerOutline(v), 'bp-ghost');
  const ph = smooth(v, PRESSURE_HULL, true);
  const defs = svg('defs', {}, g);
  const clip = svg('clipPath', { id: clipId }, defs);
  svg('path', { d: ph }, clip);
  // Armament compartments: hatched (bow torpedo room, stern torpedo / E-motor room).
  const hatch = svg('g', { 'clip-path': `url(#${clipId})` }, g);
  art(hatch, rect(v, -25.4, frameZ(16.5), -4.4, 0.7), 'bp-hatch-fill').setAttribute(
    'fill',
    `url(#${hatchId})`,
  );
  art(hatch, rect(v, frameZ(63), 25.5, -4.4, 0.7), 'bp-hatch-fill').setAttribute(
    'fill',
    `url(#${hatchId})`,
  );
  art(g, ph, 'bp-line bp-strong');

  // Pressure-tight conning tower over the control room, periscope wells.
  art(
    g,
    smooth(v, [
      [0.7, 0.5],
      [0.7, 2.95],
      [0.9, 3.14],
      [3.45, 3.14],
      [3.65, 2.95],
      [3.65, 0.5],
    ]),
    'bp-line',
  );
  art(g, line(v, [2.0, 3.14], [2.0, -2.45]) + line(v, [4.1, 4.86], [4.1, -2.45]), 'bp-fine');

  // Bulkheads: straight watertight ones and the two spherical ones around the control room.
  const [b1, b2, b3, b4, b5] = BULKHEAD_FRAMES.map(frameZ) as [
    number,
    number,
    number,
    number,
    number,
  ];
  art(
    g,
    line(v, [b1, 0.48], [b1, -4.08]) +
      line(v, [b2, 0.51], [b2, -4.19]) +
      line(v, [b5, 0.51], [b5, -4.17]),
    'bp-line',
  );
  art(
    g,
    `M${v.x(b3)} ${v.y(0.51)}Q${v.x(b3 - 0.8)} ${v.y(-1.84)} ${v.x(b3)} ${v.y(-4.19)}` +
      `M${v.x(b4)} ${v.y(0.51)}Q${v.x(b4 + 0.8)} ${v.y(-1.84)} ${v.x(b4)} ${v.y(-4.19)}`,
    'bp-line',
  );

  // Machinery outlines: E-motors, diesels, batteries; floor plates.
  art(g, rect(v, -21.6, -18.4, -3.0, -1.2), 'bp-fine');
  art(
    g,
    rect(v, -14.2, -8.3, -3.3, -0.6) +
      range(-13.6, -9.0, 0.92)
        .map((z) => line(v, [z, -0.6], [z, -1.2]))
        .join(''),
    'bp-fine',
  );
  art(g, rect(v, -7.2, -2.0, -4.0, -2.6) + rect(v, 5.9, 12.4, -4.0, -2.6), 'bp-fine');
  art(g, line(v, [-7.55, -2.45], [b5, -2.45]) + line(v, [b5, -1.95], [21.2, -1.95]), 'bp-floor');

  // Torpedo tubes (I–IV forward, V aft) and the reserve stowage cradles.
  for (const tube of BOW_TUBE_LAYOUT) {
    art(
      g,
      rect(v, tube.muzzleZ - TUBE_LENGTH_M, tube.muzzleZ, tube.y - 0.2, tube.y + 0.2),
      'bp-line',
    );
  }
  const stern = STERN_TUBE_LAYOUT;
  art(
    g,
    rect(v, stern.muzzleZ, stern.muzzleZ + TUBE_LENGTH_M, stern.y - 0.2, stern.y + 0.2),
    'bp-line',
  );
  for (const slot of RESERVE_STOWAGE) {
    art(g, torpedo(v, slot.tailZ, slot.y, 0.17), 'bp-ghost');
  }
  // Pressure-tight upper-deck containers.
  art(g, rect(v, 15.15, 22.65, 0.62, 1.22) + rect(v, -23.1, -15.6, 0.44, 1.0), 'bp-fine');
}

// ---------------------------------------------------------------------------
// Live indicators
// ---------------------------------------------------------------------------

interface TubeIndicator {
  readonly group: SVGGElement;
  readonly load: SVGPathElement;
  readonly plate: SVGGElement;
  readonly timer: SVGTextElement;
  readonly title: SVGTitleElement;
  readonly lengthUnits: number;
  lastKey: string;
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V'] as const;

function tubeIndicator(
  layer: Parent,
  v: View,
  index: number,
  muzzleZ: number,
  y: number,
  plate: { x: number; y: number; elbowX: number },
  facing: 1 | -1,
): TubeIndicator {
  const group = svg(
    'g',
    { class: 'bp-tube', 'data-tube': index + 1, 'data-state': 'ready' },
    layer,
  );
  const tailZ = muzzleZ - (TUBE_LENGTH_M - 0.2) * facing;
  // Tube bore marker: only stroked when the tube is out of action.
  svg(
    'path',
    { d: rect(v, muzzleZ - TUBE_LENGTH_M * facing, muzzleZ, y - 0.24, y + 0.24), class: 'bp-bore' },
    group,
  );
  const load = svg('path', { d: torpedo(v, tailZ, y, 0.13, facing), class: 'bp-load' }, group);
  // Outer door: a leaf across the muzzle that swings open.
  svg(
    'path',
    {
      d: rect(v, muzzleZ - 0.06 * facing, muzzleZ + 0.08 * facing, y - 0.26, y + 0.26),
      class: 'bp-door',
    },
    group,
  );
  const mx = v.x(muzzleZ);
  const my = v.y(y);
  const plateEdge = facing > 0 ? plate.x : plate.x + 48;
  svg(
    'path',
    {
      d: `M${mx} ${my}H${plate.elbowX}V${plate.y}H${plateEdge}`,
      class: 'bp-leader',
    },
    group,
  );
  const plateGroup = svg('g', { class: 'bp-plate' }, group);
  svg('rect', { x: plate.x, y: plate.y - 6.5, width: 48, height: 13, rx: 2 }, plateGroup);
  svg('circle', { cx: plate.x + 7.5, cy: plate.y, r: 3, class: 'bp-lamp' }, plateGroup);
  const roman = svg(
    'text',
    { x: plate.x + 14, y: plate.y + 2.6, class: 'bp-plate-text' },
    plateGroup,
  );
  roman.textContent = ROMAN[index]!;
  const timer = svg(
    'text',
    { x: plate.x + 45, y: plate.y + 2.6, class: 'bp-plate-timer', 'text-anchor': 'end' },
    plateGroup,
  );
  const title = svg('title', {}, group);
  return {
    group,
    load,
    plate: plateGroup,
    timer,
    title,
    lengthUnits: TUBE_LENGTH_M * BLUEPRINT_LAYOUT.scale,
    lastKey: '',
  };
}

export interface TubeView {
  readonly state: BlueprintTubeState;
  /** Reload progress 0..1 (only while reloading). */
  readonly progress: number;
  /** Whole seconds left on a reload (only while reloading). */
  readonly seconds: number;
  /** Localized tooltip / accessible description. */
  readonly tip: string;
}

/** Weapons-station blueprint: historical drawing plus the live armament indicators. */
export class TypeVIICBlueprint {
  readonly element: SVGSVGElement;
  readonly #tubes: readonly TubeIndicator[];
  readonly #reserve: readonly SVGPathElement[];
  readonly #reserveTitle: SVGTitleElement;
  #lastDoors: BlueprintDoorState | null = null;
  #lastReserve = -1;

  constructor() {
    const { width, height } = BLUEPRINT_LAYOUT;
    const root = svg('svg', {
      viewBox: `0 0 ${width} ${height}`,
      class: 'blueprint',
      role: 'img',
      'aria-label': t('weapons.schematic'),
      'data-doors': 'closed',
    });
    this.element = root;
    const hatchId = 'gw-bp-hatch';
    const clipId = 'gw-bp-pressure-hull';
    const defs = svg('defs', {}, root);
    const pattern = svg(
      'pattern',
      {
        id: hatchId,
        width: 6,
        height: 6,
        patternUnits: 'userSpaceOnUse',
        patternTransform: 'rotate(45)',
      },
      defs,
    );
    svg('line', { x1: 0, y1: 0, x2: 0, y2: 6, class: 'bp-hatch' }, pattern);

    // Drawing sheet: olive ground, frame, title block, view captions and scale bar.
    const sheet = svg('g', { class: 'bp-art' }, root);
    svg('rect', { x: 0, y: 0, width, height, class: 'bp-paper' }, sheet);
    svg('rect', { x: 2.5, y: 2.5, width: width - 5, height: height - 5, class: 'bp-frame' }, sheet);
    label(sheet, width - 10, 24, t('weapons.blueprint.title'), 'bp-title', 'end');
    label(sheet, width - 10, 34, t('weapons.blueprint.boat'), 'bp-caption', 'end');
    label(sheet, 10, 24, t('weapons.blueprint.elevation'), 'bp-caption');
    label(sheet, 10, 172, t('weapons.blueprint.section'), 'bp-caption');
    const bar = svg('g', { class: 'bp-scale' }, sheet);
    const barX = view(0).x(-33.5);
    for (let m = 0; m < 10; m++) {
      svg(
        'rect',
        {
          x: barX + m * 10,
          y: 150,
          width: 10,
          height: 2.4,
          class: m % 2 ? 'bp-scale-off' : 'bp-scale-on',
        },
        bar,
      );
    }
    label(bar, barX, 160, '0', 'bp-small', 'middle');
    label(bar, barX + 50, 160, '5', 'bp-small', 'middle');
    label(bar, barX + 100, 160, '10 m', 'bp-small', 'middle');

    drawElevation(sheet);
    drawSection(sheet, hatchId, clipId);

    // Compartment spans under the section, as on the general-arrangement plate.
    const sv = view(BLUEPRINT_LAYOUT.sectionY);
    const spans: ReadonlyArray<readonly [number, number, MessageKey, boolean]> = [
      [-25.25, frameZ(16.5), 'weapons.room.sternTorpedo', true],
      [frameZ(16.5), frameZ(29), 'weapons.room.diesel', false],
      [frameZ(29), frameZ(39), 'weapons.room.crew', false],
      [frameZ(39), frameZ(50.5), 'weapons.room.control', false],
      [frameZ(50.5), frameZ(63), 'weapons.room.officers', false],
      [frameZ(63), 25.35, 'weapons.room.bowTorpedo', true],
    ];
    const dims = svg('g', { class: 'bp-dims' }, sheet);
    for (const [z0, z1, key, armament] of spans) {
      const x0 = sv.x(z0) + 1;
      const x1 = sv.x(z1) - 1;
      art(dims, `M${x0} 280V285M${x1} 280V285M${x0} 282.5H${x1}`, 'bp-fine');
      label(
        dims,
        (x0 + x1) / 2,
        293,
        t(key),
        armament ? 'bp-room bp-room-armament' : 'bp-room',
        'middle',
      );
    }

    // Live indicator layer.
    const ind = svg('g', { class: 'bp-ind' }, root);
    const tubes: TubeIndicator[] = [];
    const plates = [
      { x: 746, y: 214, elbowX: 716 },
      { x: 746, y: 231, elbowX: 722 },
      { x: 746, y: 248, elbowX: 728 },
      { x: 746, y: 265, elbowX: 734 },
    ];
    BOW_TUBE_LAYOUT.forEach((tube, i) => {
      tubes.push(tubeIndicator(ind, sv, i, tube.muzzleZ, tube.y, plates[i]!, 1));
    });
    const sternY = sv.y(STERN_TUBE_LAYOUT.y);
    tubes.push(
      tubeIndicator(
        ind,
        sv,
        4,
        STERN_TUBE_LAYOUT.muzzleZ,
        STERN_TUBE_LAYOUT.y,
        { x: 6, y: sternY, elbowX: 60 },
        -1,
      ),
    );
    this.#tubes = tubes;

    const reserveGroup = svg('g', { class: 'bp-reserve' }, ind);
    this.#reserve = RESERVE_STOWAGE.map((slot) =>
      svg(
        'path',
        {
          d: torpedo(sv, slot.tailZ, slot.y, 0.13),
          class: 'bp-reserve-slot',
          'data-loaded': 'true',
        },
        reserveGroup,
      ),
    );
    this.#reserveTitle = svg('title', {}, reserveGroup);
  }

  /** Bow tubes 0–3 (I–IV) and the stern tube 4 (V). Rewrites the DOM only on change. */
  setTube(index: number, tube: TubeView): void {
    const ui = this.#tubes[index];
    if (!ui) return;
    const pct = tube.state === 'reloading' ? Math.round(tube.progress * 100) : 0;
    const key = `${tube.state}|${pct}|${tube.seconds}|${tube.tip}`;
    if (key === ui.lastKey) return;
    ui.lastKey = key;
    ui.group.dataset['state'] = tube.state;
    // Loaded torpedo sits in the tube; a reload hauls it in from the room; a launch runs it out.
    const facing = index === 4 ? -1 : 1;
    const shift =
      tube.state === 'reloading'
        ? -(1 - pct / 100) * ui.lengthUnits
        : tube.state === 'firing'
          ? 40
          : tube.state === 'ready'
            ? 0
            : -ui.lengthUnits;
    ui.load.style.transform = shift === 0 ? 'none' : `translateX(${round(shift * facing)}px)`;
    ui.timer.textContent = tube.state === 'reloading' ? `${tube.seconds}s` : '';
    ui.title.textContent = tube.tip;
  }

  setDoors(state: BlueprintDoorState): void {
    if (state === this.#lastDoors) return;
    this.#lastDoors = state;
    this.element.dataset['doors'] = state;
  }

  /** Bow reserve torpedoes still stowed (0..8). */
  setReserve(count: number, tip: string): void {
    const n = Math.max(0, Math.min(this.#reserve.length, Math.round(count)));
    if (n === this.#lastReserve) return;
    this.#lastReserve = n;
    const firstLoaded = this.#reserve.length - n;
    this.#reserve.forEach((slot, i) => {
      slot.dataset['loaded'] = String(i >= firstLoaded);
    });
    this.#reserveTitle.textContent = tip;
  }
}
