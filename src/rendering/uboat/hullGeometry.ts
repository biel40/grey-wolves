import { box, cap, cylinder, loft, MeshBuilder, tube, vec3, type Vec3 } from './meshBuilder.ts';
import { ATLAS, boxUv, hullUv } from './atlas.ts';
import {
  ANCHOR,
  bodyHalfWidth,
  BOW_TIP_Z,
  BOW_TORPEDO_ROWS,
  deckHalfWidthAtZ,
  deckYAt,
  DRAINAGE_AREA,
  drainageDepth,
  EXHAUST,
  EXHAUST_Z,
  HULL_BOW_STATION_Z,
  HULL_STERN_STATION_Z,
  hullStation,
  rakeShift,
  SADDLE_TANK,
  saddleBulge,
  saddleHalfHeight,
  smoothstep,
  STERN_NOSE_BULGE_M,
  STERN_TIP_Z,
  vents,
  type Side,
} from './typeVIIC.ts';

/** Tessellation of one hull level of detail. */
export interface HullLod {
  /** Points per segment of the half-section: keel->saddle, saddle, saddle->recess, recess->deck. */
  readonly segments: readonly [number, number, number, number];
  readonly maxStepM: number;
  readonly endStepM: number;
  readonly vents: boolean;
  readonly ribs: boolean;
  readonly torpedoShutters: boolean;
}

export const HULL_LODS: readonly HullLod[] = [
  {
    segments: [16, 13, 3, 6],
    maxStepM: 0.42,
    endStepM: 0.18,
    vents: true,
    ribs: true,
    torpedoShutters: true,
  },
  {
    segments: [9, 7, 2, 3],
    maxStepM: 0.9,
    endStepM: 0.38,
    vents: false,
    ribs: true,
    torpedoShutters: true,
  },
  {
    segments: [5, 4, 1, 2],
    maxStepM: 2.1,
    endStepM: 0.8,
    vents: false,
    ribs: false,
    torpedoShutters: false,
  },
  {
    segments: [3, 3, 1, 1],
    maxStepM: 4.6,
    endStepM: 1.7,
    vents: false,
    ribs: false,
    torpedoShutters: false,
  },
];

/** Inset of the wooden deck from the hull edge (steel margin). */
export const DECK_MARGIN_M = 0.05;
export const DECK_PLANK_THICKNESS_M = 0.035;
/** The extreme bow and stern decks were steel, not wood (AMP colours article). */
export const WOOD_DECK_AFT_Z = -29.6;
export const WOOD_DECK_FORE_Z = 29.2;

interface RingPoint {
  readonly x: number;
  readonly y: number;
  /** Cumulative arc length from the keel. */
  readonly s: number;
}

/** Outer half-breadth including saddle and drainage recess at station z, height y. */
export function surfaceHalfWidth(side: Side, z: number, y: number): number {
  const st = hullStation(z);
  let x = bodyHalfWidth(st, y) + saddleBulge(st, y);
  if (y > DRAINAGE_AREA.bottomY && y < DRAINAGE_AREA.topY) x -= drainageDepth(side, z);
  return x;
}

function segmentBounds(z: number): {
  yK: number;
  yJ1: number;
  yJ2: number;
  yN0: number;
  yN1: number;
  yD: number;
} {
  const st = hullStation(z);
  const yK = st.keelY;
  const yD = st.deckY;
  const h = saddleHalfHeight(st);
  const yN0 = DRAINAGE_AREA.bottomY;
  const yN1 = Math.min(DRAINAGE_AREA.topY, yD - 0.12);
  // Beyond the saddle tanks the seams only split tessellation bands: keep them where the
  // bow shutters and stern fittings expect dense rows (lower band down to -2.4 m).
  const k = Math.sqrt(st.saddle);
  const lowSeam = SADDLE_TANK.centreY - h;
  const highSeam = SADDLE_TANK.centreY + h;
  const yJ1 = clamp(-2.41 + (lowSeam + 2.41) * k, yK + 0.05, yN0 - 0.6);
  const yJ2 = clamp(-0.49 + (highSeam + 0.49) * k, yJ1 + 0.05, yN0 - 0.02);
  return { yK, yJ1, yJ2, yN0, yN1, yD };
}

/**
 * Half-section of one side at station z, from the keel centreline up to the deck
 * margin, with duplicated points at creases (saddle seams, recess corners, deck
 * edge). `counts` controls tessellation; the structure (point count) is fixed.
 */
export function halfSection(
  side: Side,
  z: number,
  counts: readonly [number, number, number, number],
): RingPoint[] {
  const st = hullStation(z);
  const b = segmentBounds(z);
  const xAt = (y: number): number => bodyHalfWidth(st, y) + saddleBulge(st, y);
  const depth = drainageDepth(side, z);
  const out: Array<{ x: number; y: number }> = [];
  const seg = (
    y0: number,
    y1: number,
    n: number,
    cluster: boolean,
    includeFirst: boolean,
  ): void => {
    const dense: Array<{ x: number; y: number }> = [];
    const m = 48;
    for (let i = 0; i <= m; i++) {
      const u = i / m;
      const y = y0 + (y1 - y0) * (cluster ? u * u : u);
      dense.push({ x: xAt(y), y });
    }
    const pts = resample(dense, n);
    out.push(...(includeFirst ? pts : pts.slice(1)));
  };
  seg(b.yK, b.yJ1, counts[0], true, true);
  out.push({ ...out[out.length - 1]! }); // saddle lower seam
  seg(b.yJ1, b.yJ2, counts[1], false, false);
  out.push({ ...out[out.length - 1]! }); // saddle upper seam
  seg(b.yJ2, b.yN0, counts[2], false, false);
  // Drainage recess: outer corner, inner corner, inner top, outer top (duplicates collapse
  // to zero-area faces where there is no recess).
  const xN0 = xAt(b.yN0);
  const xN1 = xAt(b.yN1);
  out.push({ x: xN0 - depth, y: b.yN0 });
  out.push({ x: xN1 - depth, y: b.yN1 });
  out.push({ x: xN1, y: b.yN1 });
  seg(b.yN1, b.yD, counts[3], false, false);
  out.push({ ...out[out.length - 1]! }); // deck edge crease
  out.push({ x: Math.max(0, st.deckHalfWidth - DECK_MARGIN_M), y: b.yD });
  // Arc length.
  let s = 0;
  return out.map((p, i) => {
    if (i > 0) s += Math.hypot(p.x - out[i - 1]!.x, p.y - out[i - 1]!.y);
    return { x: p.x, y: p.y, s };
  });
}

function resample(
  dense: Array<{ x: number; y: number }>,
  n: number,
): Array<{ x: number; y: number }> {
  const lengths = [0];
  for (let i = 1; i < dense.length; i++) {
    lengths.push(
      lengths[i - 1]! + Math.hypot(dense[i]!.x - dense[i - 1]!.x, dense[i]!.y - dense[i - 1]!.y),
    );
  }
  const total = lengths[lengths.length - 1]!;
  const out: Array<{ x: number; y: number }> = [];
  let j = 0;
  for (let i = 0; i <= n; i++) {
    const target = (i / n) * total;
    while (j < dense.length - 2 && lengths[j + 1]! < target) j++;
    const span = lengths[j + 1]! - lengths[j]! || 1;
    const t = Math.min(1, Math.max(0, (target - lengths[j]!) / span));
    out.push({
      x: dense[j]!.x + (dense[j + 1]!.x - dense[j]!.x) * t,
      y: dense[j]!.y + (dense[j + 1]!.y - dense[j]!.y) * t,
    });
  }
  return out;
}

/** Station positions for one side: adaptive spacing plus feature edges. */
export function hullStations(side: Side, lod: HullLod): number[] {
  const zs: number[] = [];
  let z = HULL_STERN_STATION_Z;
  while (z < HULL_BOW_STATION_Z) {
    zs.push(z);
    const nearEnd = z < -25 || z > 23;
    z += nearEnd ? lod.endStepM : lod.maxStepM;
  }
  zs.push(HULL_BOW_STATION_Z);
  const drain = DRAINAGE_AREA[side];
  const features = [
    SADDLE_TANK.aftZ,
    SADDLE_TANK.aftZ + SADDLE_TANK.endLengthM / 2,
    SADDLE_TANK.aftZ + SADDLE_TANK.endLengthM,
    SADDLE_TANK.foreZ - SADDLE_TANK.endLengthM,
    SADDLE_TANK.foreZ - SADDLE_TANK.endLengthM / 2,
    SADDLE_TANK.foreZ,
    drain.aftZ - 0.012,
    drain.aftZ,
    drain.foreZ,
    drain.foreZ + 0.012,
  ];
  for (const f of features) zs.push(f);
  if (lod.torpedoShutters) {
    for (const { aftZ, foreZ } of BOW_TORPEDO_ROWS) {
      for (const edge of [aftZ, foreZ]) {
        const near = zs.findIndex((station) => Math.abs(station - edge) <= 0.005);
        if (near >= 0) zs[near] = edge;
        else zs.push(edge);
      }
    }
  }
  zs.sort((a, b) => a - b);
  // Drop near-duplicates except the deliberate recess wall pairs.
  return zs.filter((v, i) => i === 0 || v - zs[i - 1]! > 0.005);
}

export interface BowTorpedoOpening {
  readonly name: string;
  readonly innerName: string;
  readonly side: Side;
  readonly aftZ: number;
  readonly foreZ: number;
  readonly y: number;
  readonly heightM: number;
  readonly tubeLateralM: number;
  readonly tubeForwardM: number;
  readonly innerRadiusM: number;
  readonly rimRadiusM: number;
  readonly retractDzM: number;
  readonly rings: readonly (readonly Vec3[])[];
  readonly uv: readonly (readonly [number, number][])[];
  readonly center: Vec3;
  readonly normal: Vec3;
  readonly hinge: Vec3;
}

function closestRow(section: readonly RingPoint[], y: number): number {
  let closest = 0;
  for (let i = 1; i < section.length; i++) {
    if (Math.abs(section[i]!.y - y) < Math.abs(section[closest]!.y - y)) closest = i;
  }
  return closest;
}

const sideSign = (side: Side): number => (side === 'starboard' ? 1 : -1);

/** World point of a ring point (station z, rake applied). */
function toWorld(side: Side, z: number, p: { x: number; y: number }): Vec3 {
  return vec3(sideSign(side) * p.x, p.y, z + rakeShift(z, p.y));
}

/**
 * Builds the painted hull (both sides, steel deck ends, stem/stern closures and, at
 * close LODs, vents and drainage ribs) and the wooden deck strip.
 */
export function buildHull(lod: HullLod): {
  paint: MeshBuilder;
  wood: MeshBuilder;
  bowTorpedoOpenings: BowTorpedoOpening[];
} {
  const paint = new MeshBuilder();
  const wood = new MeshBuilder();
  const bowTorpedoOpenings: BowTorpedoOpening[] = [];
  const endRings: Record<Side, { aft: Vec3[]; fore: Vec3[] }> = {
    port: { aft: [], fore: [] },
    starboard: { aft: [], fore: [] },
  };
  const endArcS: { aft: number[]; fore: number[] } = { aft: [], fore: [] };
  for (const side of ['starboard', 'port'] as const) {
    const zs = hullStations(side, lod);
    const rings: Vec3[][] = [];
    const ringUv: Array<Array<[number, number]>> = [];
    for (let idx = 0; idx < zs.length; idx++) {
      const z = zs[idx]!;
      const section = halfSection(side, z, lod.segments);
      rings.push(section.map((p) => toWorld(side, z, p)));
      ringUv.push(section.map((p) => hullUv(side, z, p.s)));
      if (side === 'starboard') {
        if (idx === 0) endArcS.aft = section.map((p) => p.s);
        if (idx === zs.length - 1) endArcS.fore = section.map((p) => p.s);
      }
    }
    endRings[side].aft = rings[0]!;
    endRings[side].fore = rings[rings.length - 1]!;

    // Pull the shutter skins from the hull's own grid so they sit flush when shut.
    const cutouts: { aft: number; fore: number; bottom: number; top: number }[] = [];
    if (lod.torpedoShutters) {
      for (const spec of BOW_TORPEDO_ROWS) {
        const centerZ = (spec.aftZ + spec.foreZ) / 2;
        const section = halfSection(side, centerZ, lod.segments);
        const aft = zs.indexOf(spec.aftZ);
        const fore = zs.indexOf(spec.foreZ);
        const bottom = closestRow(section, spec.y - spec.heightM / 2);
        const top = closestRow(section, spec.y + spec.heightM / 2);
        const center = surfacePoint(side, centerZ, spec.y);
        cutouts.push({ aft, fore, bottom, top });
        bowTorpedoOpenings.push({
          name: spec.names[side],
          innerName: spec.innerNames[side],
          side,
          aftZ: spec.aftZ,
          foreZ: spec.foreZ,
          y: spec.y,
          heightM: spec.heightM,
          tubeLateralM: spec.tubeLateralM,
          tubeForwardM: spec.tubeForwardM,
          innerRadiusM: spec.innerRadiusM,
          rimRadiusM: spec.rimRadiusM,
          retractDzM: spec.retractDzM,
          rings: rings.slice(aft, fore + 1).map((ring) => ring.slice(bottom, top + 1)),
          uv: ringUv.slice(aft, fore + 1).map((uv) => uv.slice(bottom, top + 1)),
          center: center.p,
          normal: center.n,
          hinge: surfacePoint(side, spec.aftZ, spec.y).p,
        });
      }
    }
    // Rows run aft -> fore; columns run keel -> deck. Starboard: cross(up, fore) = +X.
    const first = loft(paint, rings, {
      flip: side === 'port',
      uv: (row, col) => ringUv[row]![col]!,
      omitQuad: (row, col) => {
        for (const { aft, fore, bottom, top } of cutouts) {
          if (row >= aft && row < fore && col >= bottom && col < top) return true;
        }
        return false;
      },
    });
    // Baked ambient occlusion: drainage recess, saddle undersides, stern belly & keel.
    paint.shade((x, y, z) => cavityShade(side, x, y, z), first);
  }
  closeEnds(paint, endRings, endArcS, lod);
  buildDeckEnds(paint, lod);
  buildWoodDeck(wood, lod);
  if (lod.ribs) buildDrainageRibs(paint, lod.vents);
  if (lod.vents) {
    buildSternChineBead(paint);
    buildVentDecals(paint);
  }
  return { paint, wood, bowTorpedoOpenings };
}

/** Baked ambient occlusion inside the drainage recess, under the saddle tanks and stern belly. */
function cavityShade(side: Side, _x: number, y: number, z: number): number {
  if (y > DRAINAGE_AREA.bottomY && y < DRAINAGE_AREA.topY && drainageDepth(side, z) > 0) {
    return 0.55;
  }
  let shade = 1;
  // Subtle underside grounding under the overhanging stern belly above the rudders & screws.
  if (z < -28.5 && y < -0.95) {
    const aft = smoothstep(-28.5, -32.4, z);
    const low = smoothstep(-0.95, -1.75, y);
    shade *= 1 - 0.22 * aft * low;
  }
  // Soft shadow crease along the bottom edge of the saddle tanks and deep keel.
  if (z > SADDLE_TANK.aftZ && z < SADDLE_TANK.foreZ && y < -2.65 && y > -3.5) {
    shade *= 0.9;
  }
  if (y < -4.2) {
    shade *= 0.88 + 0.12 * smoothstep(-4.74, -4.2, y);
  }
  return shade;
}

/**
 * Rounded bluff sternpost nose and sleek stem closure joining both hull halves.
 * Mapped with continuous hull UVs so the waterline paint split and seams wrap seamlessly.
 */
function closeEnds(
  paint: MeshBuilder,
  rings: Record<Side, { aft: Vec3[]; fore: Vec3[] }>,
  arcS: { aft: number[]; fore: number[] },
  lod: HullLod,
): void {
  const aftSteps = lod.vents ? 6 : lod.ribs ? 4 : 2;
  const foreSteps = lod.vents ? 4 : lod.ribs ? 2 : 1;

  for (const end of ['aft', 'fore'] as const) {
    const star = rings.starboard[end];
    const port = rings.port[end];
    const sArr = arcS[end];
    const stationZ = end === 'aft' ? HULL_STERN_STATION_Z : HULL_BOW_STATION_Z;
    const steps = end === 'aft' ? aftSteps : foreSteps;
    // Fore: a rounded stem bar (half-round of the ~0.1 m stem breadth), not a knife edge.
    const maxBulge = end === 'aft' ? STERN_NOSE_BULGE_M : 0.06;
    const signZ = end === 'aft' ? -1 : 1;
    const bulgeRefW = end === 'aft' ? 0.06 : 0.1;

    const cols: Vec3[][] = [];
    for (let k = 0; k <= steps; k++) {
      // Aft runs starboard (+PI/2) -> port (-PI/2); fore runs port (-PI/2) -> starboard (+PI/2).
      const t = k / steps;
      const theta = end === 'aft' ? (0.5 - t) * Math.PI : (t - 0.5) * Math.PI;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      const col: Vec3[] = [];
      for (let i = 0; i < star.length; i++) {
        const sp = star[i]!;
        const pp = port[i]!;
        const w = Math.abs(sp.x);
        const y = (sp.y + pp.y) * 0.5;
        const zBase = (sp.z + pp.z) * 0.5;
        const bulge = maxBulge * Math.min(1, w / bulgeRefW);
        col.push(vec3(w * sinT, y, zBase + signZ * bulge * cosT));
      }
      cols.push(col);
    }
    const first = loft(paint, cols, {
      flip: true,
      uv: (_row, col) => hullUv('starboard', stationZ, sArr[col] ?? 0),
    });
    paint.shade((x, y, z) => cavityShade('starboard', x, y, z), first);
  }
}

/** Raised 3D horizontal lap-weld chine bead wrapping around the lower stern nose (LOD0). */
function buildSternChineBead(paint: MeshBuilder): void {
  const lowerUv = boxUv(ATLAS.lowerHullPaint, 3.8, 1.1);
  const stbdPts: Vec3[] = [];
  const portPts: Vec3[] = [];
  const chineY = (z: number): number => -0.38 - 0.24 * smoothstep(HULL_STERN_STATION_Z, -26.0, z);
  const n = 22;
  for (let i = 0; i <= n; i++) {
    const z = -26.2 + ((HULL_STERN_STATION_Z - -26.2) * i) / n;
    const y = chineY(z);
    const sp = surfacePoint('starboard', z, y);
    const pp = surfacePoint('port', z, y);
    stbdPts.push(vec3(sp.p.x + sp.n.x * 0.006, sp.p.y + sp.n.y * 0.006, sp.p.z + sp.n.z * 0.006));
    portPts.push(vec3(pp.p.x + pp.n.x * 0.006, pp.p.y + pp.n.y * 0.006, pp.p.z + pp.n.z * 0.006));
  }
  // Wrap continuously around the rounded bluff stern nose from starboard to port.
  const yTip = chineY(HULL_STERN_STATION_Z);
  const wTip = surfaceHalfWidth('starboard', HULL_STERN_STATION_Z, yTip) + 0.006;
  const zTipBase = HULL_STERN_STATION_Z + rakeShift(HULL_STERN_STATION_Z, yTip);
  const nosePts: Vec3[] = [];
  for (let k = 1; k < 6; k++) {
    const theta = (0.5 - k / 6) * Math.PI;
    nosePts.push(
      vec3(wTip * Math.sin(theta), yTip, zTipBase - (STERN_NOSE_BULGE_M + 0.006) * Math.cos(theta)),
    );
  }
  const fullPath = [...stbdPts, ...nosePts, ...portPts.toReversed()];
  const first = tube(paint, fullPath, 0.02, 6, true);
  paint.mapUvs(lowerUv, first);
  paint.shade(() => 0.9, first);
}

/** Steel deck at the extreme bow and stern (painted dark, per the colours article). */
function buildDeckEnds(paint: MeshBuilder, lod: HullLod): void {
  const strips: Array<[number, number]> = [
    [HULL_STERN_STATION_Z, WOOD_DECK_AFT_Z],
    [WOOD_DECK_FORE_Z, HULL_BOW_STATION_Z],
  ];
  for (const [z0, z1] of strips) {
    const rings: Vec3[][] = [];
    const n = Math.max(2, Math.ceil((z1 - z0) / lod.endStepM));
    for (let i = 0; i <= n; i++) {
      const z = z0 + ((z1 - z0) * i) / n;
      const y = deckYAt(z);
      const w = Math.max(0, deckHalfWidthAtZ(z) - DECK_MARGIN_M);
      const zz = z + rakeShift(z, y);
      rings.push([vec3(-w, y, zz), vec3(w, y, zz)]);
    }
    loft(paint, rings, {
      flip: true,
      uv: (_r, _c, p) =>
        ATLAS.darkPaint.uv(0.5 + p.x / 4, (p.z - STERN_TIP_Z) / (BOW_TIP_Z - STERN_TIP_Z)),
    });
  }
  // Rounded steel deck cap closing the top of the bluff cruiser stern nose.
  const yS = deckYAt(HULL_STERN_STATION_Z);
  const wS = Math.max(0, deckHalfWidthAtZ(HULL_STERN_STATION_Z) - DECK_MARGIN_M);
  const zzS = HULL_STERN_STATION_Z + rakeShift(HULL_STERN_STATION_Z, yS);
  const capPts: Vec3[] = [];
  const capSteps = lod.vents ? 6 : 4;
  for (let k = 0; k <= capSteps; k++) {
    const theta = (-0.5 + k / capSteps) * Math.PI;
    capPts.push(vec3(wS * Math.sin(theta), yS, zzS - STERN_NOSE_BULGE_M * Math.cos(theta)));
  }
  cap(paint, capPts, vec3(0, 1, 0), (p) =>
    ATLAS.darkPaint.uv(0.5 + p.x / 4, (p.z - STERN_TIP_Z) / (BOW_TIP_Z - STERN_TIP_Z)),
  );
}

/** Wooden planked deck (tiling texture in metres) with a shallow edge face. */
function buildWoodDeck(wood: MeshBuilder, lod: HullLod): void {
  const rings: Vec3[][] = [];
  const n = Math.max(8, Math.ceil((WOOD_DECK_FORE_Z - WOOD_DECK_AFT_Z) / lod.maxStepM));
  for (let i = 0; i <= n; i++) {
    const z = WOOD_DECK_AFT_Z + ((WOOD_DECK_FORE_Z - WOOD_DECK_AFT_Z) * i) / n;
    const y = deckYAt(z);
    const w = deckHalfWidthAtZ(z) - DECK_MARGIN_M;
    const zz = z + rakeShift(z, y);
    const top = y + DECK_PLANK_THICKNESS_M;
    // Corner points are duplicated so the edge faces get hard edges.
    rings.push([
      vec3(-w, y, zz),
      vec3(-w, top, zz),
      vec3(-w, top, zz),
      vec3(w, top, zz),
      vec3(w, top, zz),
      vec3(w, y, zz),
    ]);
  }
  const first = loft(wood, rings, {
    flip: true,
    uv: (_r, _c, p) => [p.x / 2.0 + 0.5, p.z / 4.0],
  });
  // Edges and the area near the hull edge darker (water runs off there).
  wood.shade(
    (x, _y, z) =>
      1 - 0.25 * Math.min(1, Math.max(0, (Math.abs(x) - (deckHalfWidthAtZ(z) - 0.45)) / 0.4)),
    first,
  );
}

/** Thin frames visible inside the drainage recess (60 cm spacing) and the four thick supports. */
function buildDrainageRibs(paint: MeshBuilder, detailed: boolean): void {
  const { bottomY, topY, depthM, ribSpacingM } = DRAINAGE_AREA;
  for (const side of ['starboard', 'port'] as const) {
    const { aftZ, foreZ } = DRAINAGE_AREA[side];
    const sign = sideSign(side);
    const step = detailed ? ribSpacingM : ribSpacingM * 2;
    for (let z = aftZ + step; z < foreZ - 0.1; z += step) {
      const yMid = (bottomY + topY) / 2;
      const x = surfaceHalfWidth(side, z, yMid) + depthM * 0.5;
      const first = box(paint, depthM, topY - bottomY, 0.035);
      paint.place({ x: sign * x, y: yMid, z }, first);
      paint.mapUvs(() => ATLAS.darkPaint.uv(0.3, 0.3), first);
      paint.shade(() => 0.45, first);
    }
    if (!detailed) continue;
    for (const t of [0.3, 0.7]) {
      const z = aftZ + (foreZ - aftZ) * t;
      const x = surfaceHalfWidth(side, z, (bottomY + topY) / 2) + depthM * 0.45;
      const first = cylinder(paint, 0.05, bottomY, topY, 8, false);
      paint.place({ x: sign * x, z }, first);
      paint.mapUvs(() => ATLAS.darkPaint.uv(0.3, 0.3), first);
      paint.shade(() => 0.5, first);
    }
  }
}

/** Point on the outer surface (station z, height y) with its outward normal. */
export function surfacePoint(side: Side, z: number, y: number): { p: Vec3; n: Vec3 } {
  const sign = sideSign(side);
  const x = surfaceHalfWidth(side, z, y);
  const e = 0.01;
  const dxdy = (surfaceHalfWidth(side, z, y + e) - surfaceHalfWidth(side, z, y - e)) / (2 * e);
  const dxdz = (surfaceHalfWidth(side, z + e, y) - surfaceHalfWidth(side, z - e, y)) / (2 * e);
  const nx = sign;
  const ny = -dxdy;
  const nz = -dxdz;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { p: vec3(sign * x, y, z + rakeShift(z, y)), n: vec3(nx / len, ny / len, nz / len) };
}

/** Arc length from the keel to height y on the half-section at z (for texture lookups). */
export function arcLengthAt(side: Side, z: number, y: number): number {
  const section = halfSection(side, z, [24, 20, 6, 10]);
  for (let i = 1; i < section.length; i++) {
    const a = section[i - 1]!;
    const b = section[i]!;
    if ((a.y <= y && b.y >= y) || (a.y >= y && b.y <= y)) {
      const t = b.y === a.y ? 0 : (y - a.y) / (b.y - a.y);
      return a.s + (b.s - a.s) * t;
    }
  }
  return section[section.length - 1]!.s;
}

/** Horizontal stadium (pill slot) or circular outline offsets in `(dz, dySurface)` metres. */
function ventOutline(
  length: number,
  height: number,
  round: boolean,
): Array<readonly [number, number]> {
  const halfL = length * 0.5;
  const halfH = height * 0.5;
  const pts: Array<readonly [number, number]> = [];
  if (round || halfL <= halfH) {
    const k = 10;
    for (let i = 0; i < k; i++) {
      const a = (i / k) * Math.PI * 2;
      pts.push([Math.cos(a) * halfL, Math.sin(a) * halfH]);
    }
    return pts;
  }
  const r = halfH;
  const flatHalf = halfL - r;
  const halfSegs = 6;
  // Counter-clockwise in (z, y): fore semicircle (-PI/2 -> +PI/2), then aft (+PI/2 -> +3PI/2).
  for (let i = 0; i <= halfSegs; i++) {
    const theta = -Math.PI * 0.5 + (i / halfSegs) * Math.PI;
    pts.push([flatHalf + Math.cos(theta) * r, Math.sin(theta) * r]);
  }
  for (let i = 0; i <= halfSegs; i++) {
    const theta = Math.PI * 0.5 + (i / halfSegs) * Math.PI;
    pts.push([-flatHalf + Math.cos(theta) * r, Math.sin(theta) * r]);
  }
  return pts;
}

/** Flush dark vent and outlet cutouts laid just proud of the hull (LOD0 only). */
function buildVentDecals(paint: MeshBuilder): void {
  const decals: Array<{
    side: Side;
    z: number;
    y: number;
    length: number;
    height: number;
    round: boolean;
    shade: number;
    offset: number;
  }> = [];
  for (const v of vents()) {
    decals.push({ ...v, round: v.shape === 'round', shade: 0.14, offset: 0.005 });
  }
  for (const side of ['starboard', 'port'] as const) {
    decals.push({
      side,
      z: EXHAUST_Z,
      y: deckYAt(EXHAUST_Z) - EXHAUST.offsetBelowDeck,
      length: EXHAUST.length,
      height: EXHAUST.height,
      round: false,
      shade: 0.09,
      offset: 0.006,
    });
    if (side === ANCHOR.side)
      decals.push({
        side,
        z: ANCHOR.z,
        y: ANCHOR.y,
        length: 0.95,
        height: 0.75,
        round: false,
        shade: 0.35,
        offset: 0.008,
      });
  }
  for (const d of decals) {
    const centre = surfacePoint(d.side, d.z, d.y);
    const cosSlope = Math.max(0.5, Math.abs(centre.n.x));
    const outline = ventOutline(d.length, d.height, d.round);
    const k = outline.length;
    const ring: Array<{ p: Vec3; n: Vec3; s: number; z: number }> = [];
    for (let i = 0; i < k; i++) {
      const [dz, dySurf] = outline[i]!;
      const vz = d.z + dz;
      const vy = d.y + dySurf * cosSlope;
      const { p, n } = surfacePoint(d.side, vz, vy);
      ring.push({
        p: vec3(p.x + n.x * d.offset, p.y + n.y * d.offset, p.z + n.z * d.offset),
        n,
        s: arcLengthAt(d.side, vz, vy),
        z: vz,
      });
    }
    const first = paint.vertexCount;
    const [cu, cv] = hullUv(d.side, d.z, arcLengthAt(d.side, d.z, d.y));
    const c0 = paint.vertex(
      centre.p.x + centre.n.x * d.offset,
      centre.p.y + centre.n.y * d.offset,
      centre.p.z + centre.n.z * d.offset,
      cu,
      cv,
      d.shade,
    );
    paint.setNormal(c0, centre.n.x, centre.n.y, centre.n.z);
    for (let i = 0; i < k; i++) {
      const r = ring[i]!;
      const [u, v] = hullUv(d.side, r.z, r.s);
      const vi = paint.vertex(r.p.x, r.p.y, r.p.z, u, v, Math.min(1, d.shade * 1.75));
      paint.setNormal(vi, r.n.x, r.n.y, r.n.z);
    }
    for (let i = 0; i < k; i++) {
      const a = first + 1 + i;
      const b = first + 1 + ((i + 1) % k);
      // Ring runs +z -> +y; on starboard (normal +X) cross(dz, dy) faces outward.
      if (d.side === 'starboard') paint.triangle(c0, a, b);
      else paint.triangle(c0, b, a);
    }
  }
  // 3D raised oval steel exhaust cowling flange on both flanks at EXHAUST_Z.
  const darkUv = boxUv(ATLAS.darkPaint, 1.5, 0.4);
  const exhaustOutline = ventOutline(EXHAUST.length + 0.05, EXHAUST.height + 0.04, false);
  for (const side of ['starboard', 'port'] as const) {
    const ey = deckYAt(EXHAUST_Z) - EXHAUST.offsetBelowDeck;
    const cosSlope = Math.max(0.5, Math.abs(surfacePoint(side, EXHAUST_Z, ey).n.x));
    const flangePts: Vec3[] = [];
    for (let i = 0; i <= exhaustOutline.length; i++) {
      const [dz, dySurf] = exhaustOutline[i % exhaustOutline.length]!;
      const { p, n } = surfacePoint(side, EXHAUST_Z + dz, ey + dySurf * cosSlope);
      flangePts.push(vec3(p.x + n.x * 0.02, p.y + n.y * 0.02, p.z + n.z * 0.02));
    }
    const f = tube(paint, flangePts, 0.02, 6, false);
    paint.mapUvs(darkUv, f);
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
