/**
 * Canonical Type VIIC exterior: U 96 (Germaniawerft, Kiel, werk 601) as on its 4th
 * patrol, 12 Apr - 22 May 1941. Sources, confidence and deviations:
 * docs/TYPE_VIIC_REFERENCE.md. Pure data and functions (no Babylon): the geometry,
 * texture and test code all read from here, so a correction happens in one place.
 *
 * Model space: metres, +Z toward the bow, +X to starboard, +Y up, origin on the design
 * waterline at mid-length (LOA). Babylon is left-handed, so +X is starboard when +Z
 * points forward.
 */

export const TYPE_VIIC_DIMENSIONS = Object.freeze({
  lengthOverallM: 67.1,
  beamM: 6.2,
  draughtM: 4.74,
  /** Keel to the top of the bridge bulwark (periscopes and wires excluded). */
  heightM: 9.6,
  pressureHullLengthM: 50.5,
  pressureHullDiameterM: 4.7,
  frameSpacingM: 0.6,
});

/** Configuration switches, each tied to a dated source (see the reference doc). */
export const CANONICAL_CONFIGURATION = Object.freeze({
  boat: 'U 96',
  date: '1941-04 / 1941-05 (4th patrol)',
  conningTower: 'Turm 0',
  netCutter: true, // removal ordered 1 Mar 1941; U 96 still had it on 22 May 1941
  breakwaters: false, // removed early on U 96; replaced by a curved line of 26 small vents
  windDeflector: true, // present on U 96 by April 1941
  deckGun: '8.8 cm SK C/35, unshielded',
  flak: 'single 2 cm C/30 on the tower platform',
  mastAntennaHousing: false, // group 2 boat (U 93 - U 98)
  airIntakeGrill: 'slat grill SG1',
  exhaustOutlet: 'style 2 (oval above the rear vent line)',
  upperColour: 'Dunkelgrau 51',
  lowerColour: 'Schiffsbodenfarbe III Grau',
});

const Z_TIP = TYPE_VIIC_DIMENSIONS.lengthOverallM / 2;
export const BOW_TIP_Z = Z_TIP;
export const STERN_TIP_Z = -Z_TIP;
export const KEEL_Y = -TYPE_VIIC_DIMENSIONS.draughtM;
export const BRIDGE_TOP_Y = TYPE_VIIC_DIMENSIONS.heightM - TYPE_VIIC_DIMENSIONS.draughtM;

/**
 * Kriegsmarine paint references (sRGB 0-255) calibrated for linear PBR lighting: plain
 * Dunkelgrau 51 upper works (no camouflage on U 96 in 1941) over Schiffsbodenfarbe III
 * Grau, Teerfirnis deck wood.
 */
export const PAINT = Object.freeze({
  /** Upper hull and tower: plain Dunkelgrau 51 (AMP colours, U 96 1941). */
  dunkelgrau51: [142, 151, 157] as const,
  /** Chipped shipyard zinc-lead primer exposed along high-wear edges and lips. */
  primerGrey: [168, 170, 164] as const,
  /** Lower anti-fouling hull below design waterline (Schiffsbodenfarbe III Grau). */
  schiffsboden3Grau: [76, 84, 90] as const,
  /** Teerfirnis-treated wooden deck planks, salt-bleached and foot-worn on patrol. */
  blackPreservative: [68, 66, 61] as const,
  /** Dark painted steel hatches, steel bow/stern deck plates and coamings. */
  hatchBlack: [70, 74, 78] as const,
  rust: [116, 58, 30] as const,
  rustDark: [68, 36, 20] as const,
  rustLight: [158, 96, 52] as const,
  salt: [220, 222, 218] as const,
  soot: [40, 40, 39] as const,
});

// ---------------------------------------------------------------------------
// Hull lines. Station tables (z -> value) interpolated with a monotone cubic, so
// the curves never overshoot between stations. Ends of the station range are the
// stem/stern at the waterline; the deck tips reach BOW_TIP_Z / STERN_TIP_Z through
// the rake shear below.
// ---------------------------------------------------------------------------

export const HULL_BOW_STATION_Z = 32.56;
export const HULL_STERN_STATION_Z = -33.365;
/** Subtle aft rake of the stern (dz per metre of height). */
const STERN_RAKE = 0.11;
/** Rounded aft protrusion of the bluff cruiser sternpost nose at the stern station. */
export const STERN_NOSE_BULGE_M = 0.08;

type Table = readonly (readonly [number, number])[];

const KEEL_TABLE: Table = [
  [-33.365, -0.68],
  [-33.0, -1.08],
  [-32.45, -1.4],
  [-31.8, -1.56],
  [-30.8, -1.74],
  [-29.9, -1.9],
  [-28.8, -2.22],
  [-27.2, -2.95],
  [-25.0, -3.72],
  [-22.0, -4.32],
  [-17.0, -4.68],
  [-12.0, -4.74],
  [20, -4.74],
  [24, -4.66],
  [27, -4.4],
  [29.5, -3.85],
  [31.2, -2.95],
  [32.1, -1.95],
  [32.56, -0.9],
];

const DECK_TABLE: Table = [
  [-33.365, 0.96],
  [-30.0, 1.03],
  [-20, 1.1],
  [-10, 1.15],
  [8, 1.15],
  [14, 1.25],
  [20, 1.55],
  [25, 1.95],
  [29, 2.35],
  [32.56, 2.75],
];

const DECK_HALF_WIDTH_TABLE: Table = [
  [-33.365, 0.15],
  [-32.4, 0.42],
  [-30.8, 0.68],
  [-28.0, 0.88],
  [-22.0, 1.08],
  [-14, 1.32],
  [-6, 1.55],
  [0, 1.65],
  [6, 1.62],
  [12, 1.48],
  [18, 1.3],
  [24, 1.2],
  [28.5, 0.86],
  [31, 0.5],
  [32.56, 0.07],
];

/** Body half-breadths; aft of the saddle tanks from the US Navy schematic plan view. */
const BODY_HALF_WIDTH_TABLE: Table = [
  [-33.365, 0.24],
  [-32.85, 0.62],
  [-32.1, 0.9],
  [-31.0, 1.06],
  [-29.5, 1.16],
  [-27.5, 1.24],
  [-24.5, 1.45],
  [-21, 1.72],
  [-18, 1.94],
  [-15, 2.16],
  [-12, 2.3],
  [-8, 2.35],
  [6, 2.35],
  [12, 2.27],
  [15, 2.13],
  [18, 1.94],
  [20.5, 1.77],
  [23, 1.63],
  [25.5, 1.46],
  [27, 1.28],
  [28.5, 1.05],
  [30, 0.78],
  [31.8, 0.42],
  [32.56, 0.1],
];

/** Height of the widest body line: the pressure hull centre (-2.2 m) amidships. */
const BODY_MAX_Y_TABLE: Table = [
  [-33.365, -0.38],
  [-32.6, -0.56],
  [-31.5, -0.8],
  [-29.8, -1.12],
  [-27.5, -1.5],
  [-24.5, -1.9],
  [-21, -2.1],
  [-16, -2.2],
  [14, -2.2],
  [20, -1.88],
  [24, -1.3],
  [27, -0.5],
  [30, 0.35],
  [32.56, 0.95],
];

/** Fullness of the lower section (superellipse exponent): broad cruiser stern, round pressure hull, V bow. */
const LOWER_FULLNESS_TABLE: Table = [
  [-33.365, 2.1],
  [-31.5, 2.3],
  [-27.5, 2.1],
  [-18, 2.02],
  [16, 2.02],
  [27, 1.95],
  [32.56, 1.7],
];

/**
 * Fullness of the upper section, pressure-hull side to casing edge. Values above 2 carry the
 * breadth higher before rolling into the deck margin: the full shoulders that give the VIIC its
 * heavy, broad-backed look in photographs (deck width and maximum beam stay unchanged).
 */
const UPPER_FULLNESS_TABLE: Table = [
  [-33.365, 2.05],
  [-26, 2.45],
  [-18, 2.6],
  [18, 2.6],
  [27, 2.45],
  [32.56, 2.1],
];

/**
 * Saddle tanks: bean-shaped blisters riding high on the pressure hull, from its crown down
 * to about its centreline (frame sections of the US Navy schematic), with long tapered ends.
 */
export const SADDLE_TANK = Object.freeze({
  aftZ: -15.8,
  foreZ: 16.6,
  /** Length over which each end fades into the hull. */
  endLengthM: 1.4,
  maxHalfWidthM: TYPE_VIIC_DIMENSIONS.beamM / 2,
  centreY: -0.95,
  halfHeightM: 1.3,
});

/** Outer half-breadth over the saddle tanks (plan view of the US Navy Type VIIC schematic). */
const SADDLE_WIDTH_TABLE: Table = [
  [-15.8, 2.12],
  [-15, 2.22],
  [-13.5, 2.38],
  [-12.1, 2.56],
  [-10.6, 2.69],
  [-9.1, 2.82],
  [-7.7, 2.9],
  [-6.2, 2.96],
  [-3.3, 3.05],
  [-1.5, 3.1],
  [2.5, 3.1],
  [5.4, 3.02],
  [8.3, 2.88],
  [11.2, 2.64],
  [14.1, 2.31],
  [15.5, 2.12],
  [16.6, 1.98],
];
const saddleWidthAt = pchip(SADDLE_WIDTH_TABLE);
/** Saddle bulge (m) beyond the body amidships; the relative factor `saddle` is 1 there. */
const SADDLE_FULL_BULGE_M = 0.7;

/**
 * Central drainage area: the long free-flooding opening above the saddle tanks.
 * Port is shorter than starboard (AMP vent-pattern article).
 */
export const DRAINAGE_AREA = Object.freeze({
  bottomY: 0.3,
  topY: 0.62,
  depthM: 0.2,
  starboard: Object.freeze({ aftZ: -12.6, foreZ: 13.2 }),
  port: Object.freeze({ aftZ: -12.0, foreZ: 11.6 }),
  ribSpacingM: 0.6,
});

export type Side = 'port' | 'starboard';

export interface HullStation {
  readonly keelY: number;
  readonly deckY: number;
  readonly deckHalfWidth: number;
  readonly bodyHalfWidth: number;
  readonly bodyMaxY: number;
  readonly lowerFullness: number;
  readonly upperFullness: number;
  /** 0..1 saddle tank presence (relative bulge; 1 amidships). */
  readonly saddle: number;
  /** Lateral bulge of the saddle tank beyond the body at its centre height (m). */
  readonly saddleBulgeM: number;
}

const keelAt = pchip(KEEL_TABLE);
const deckAt = pchip(DECK_TABLE);
const deckHalfWidthAt = pchip(DECK_HALF_WIDTH_TABLE);
const bodyHalfWidthAt = pchip(BODY_HALF_WIDTH_TABLE);
const bodyMaxYAt = pchip(BODY_MAX_Y_TABLE);
const lowerFullnessAt = pchip(LOWER_FULLNESS_TABLE);
const upperFullnessAt = pchip(UPPER_FULLNESS_TABLE);

export function hullStation(z: number): HullStation {
  const zc = Math.min(HULL_BOW_STATION_Z, Math.max(HULL_STERN_STATION_Z, z));
  const bare: HullStation = {
    keelY: keelAt(zc),
    deckY: deckAt(zc),
    deckHalfWidth: deckHalfWidthAt(zc),
    bodyHalfWidth: bodyHalfWidthAt(zc),
    bodyMaxY: bodyMaxYAt(zc),
    lowerFullness: lowerFullnessAt(zc),
    upperFullness: upperFullnessAt(zc),
    saddle: 0,
    saddleBulgeM: 0,
  };
  const bulge = saddleBulgeAt(zc, bodyHalfWidth(bare, SADDLE_TANK.centreY));
  return { ...bare, saddleBulgeM: bulge, saddle: Math.min(1, bulge / SADDLE_FULL_BULGE_M) };
}

export function deckYAt(z: number): number {
  return deckAt(Math.min(HULL_BOW_STATION_Z, Math.max(HULL_STERN_STATION_Z, z)));
}

export function deckHalfWidthAtZ(z: number): number {
  return deckHalfWidthAt(Math.min(HULL_BOW_STATION_Z, Math.max(HULL_STERN_STATION_Z, z)));
}

function saddleBulgeAt(z: number, bodyAtCentre: number): number {
  const { aftZ, foreZ, endLengthM } = SADDLE_TANK;
  if (z <= aftZ || z >= foreZ) return 0;
  const fade = Math.min(
    smoothstep(aftZ, aftZ + endLengthM, z),
    1 - smoothstep(foreZ - endLengthM, foreZ, z),
  );
  return Math.max(0, saddleWidthAt(z) - bodyAtCentre) * fade;
}

/**
 * Stem shift (m forward of the bow station) by height: nearly vertical under the deck tip,
 * convex through the waterline, raking back into the forefoot (US Navy schematic profile).
 */
const stemShiftAt = pchip([
  [-4.8, -1.73],
  [-2.5, -0.95],
  [-1.6, -0.64],
  [-0.9, -0.42],
  [-0.32, -0.06],
  [0.48, 0.36],
  [1.28, 0.8],
  [2.0, 0.95],
  [2.75, 0.99],
]);

/** Longitudinal shift applied to a hull point at station z and height y (stem/stern rake). */
export function rakeShift(z: number, y: number): number {
  if (z > 24) return stemShiftAt(y) * smoothstep(24, HULL_BOW_STATION_Z, z);
  if (z < -26) return -y * STERN_RAKE * smoothstep(-26, HULL_STERN_STATION_Z, z);
  return 0;
}

/** Deck surface point (station solved so that the raked deck reaches world z `zw`). */
export function deckPointAtWorldZ(zw: number): { stationZ: number; y: number; halfWidth: number } {
  let lo = HULL_STERN_STATION_Z;
  let hi = HULL_BOW_STATION_Z;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (mid + rakeShift(mid, deckYAt(mid)) < zw) lo = mid;
    else hi = mid;
  }
  const z = (lo + hi) / 2;
  return { stationZ: z, y: deckYAt(z), halfWidth: deckHalfWidthAtZ(z) };
}

/**
 * Half-breadth of the bare hull body (no saddle, no drainage recess) at height y,
 * clamped to the station's vertical extent.
 */
export function bodyHalfWidth(st: HullStation, y: number): number {
  const { keelY, deckY, bodyHalfWidth: wB, bodyMaxY: yB, deckHalfWidth: wD } = st;
  if (y <= yB) {
    const t = Math.min(1, Math.max(0, (yB - y) / Math.max(1e-6, yB - keelY)));
    return wB * Math.pow(1 - Math.pow(t, st.lowerFullness), 1 / st.lowerFullness);
  }
  const t = Math.min(1, Math.max(0, (y - yB) / Math.max(1e-6, deckY - yB)));
  return wD + (wB - wD) * Math.pow(1 - Math.pow(t, st.upperFullness), 1 / st.upperFullness);
}

/**
 * Extra half-breadth of the saddle tank at height y: a bean section, fuller below its
 * centre so it curls back onto the pressure hull with a visible lower seam.
 */
export function saddleBulge(st: HullStation, y: number): number {
  if (st.saddleBulgeM <= 0) return 0;
  const t = (y - SADDLE_TANK.centreY) / saddleHalfHeight(st);
  if (Math.abs(t) >= 1) return 0;
  const k = t < 0 ? 2.3 : 2.0;
  return st.saddleBulgeM * Math.pow(1 - Math.pow(Math.abs(t), k), SADDLE_SECTION_EXPONENT);
}

/**
 * Section exponent of the saddle bean (0.5 = ellipse). Lower is fuller: rounder, heavier tank
 * flanks for the same maximum beam, as the welded blisters read in period photographs.
 */
const SADDLE_SECTION_EXPONENT = 0.36;

/** Vertical half-extent of the saddle tank: the bean shrinks with its tapered ends. */
export function saddleHalfHeight(st: HullStation): number {
  return SADDLE_TANK.halfHeightM * (0.42 + 0.58 * Math.sqrt(st.saddle));
}

export function drainageRange(side: Side): { aftZ: number; foreZ: number } {
  return DRAINAGE_AREA[side];
}

/** Recess depth of the drainage area at station z (0 outside it). */
export function drainageDepth(side: Side, z: number): number {
  const { aftZ, foreZ } = DRAINAGE_AREA[side];
  return z >= aftZ && z <= foreZ ? DRAINAGE_AREA.depthM : 0;
}

/** Outer half-breadth (body + saddle) at station z, height y. */
export function hullHalfWidth(z: number, y: number): number {
  const st = hullStation(z);
  return bodyHalfWidth(st, y) + saddleBulge(st, y);
}

// ---------------------------------------------------------------------------
// Feature stations (estimated from profile proportions unless the reference doc
// cites a source). All z in model space.
// ---------------------------------------------------------------------------

export const TOWER = Object.freeze({
  baseFrontZ: 5.55,
  /** Aft end of the single Turm 0 fairing, under the round flak platform (US Navy plan). */
  baseAftZ: -2.3,
  baseHalfWidth: 1.5,
  sprayDeflectorY: 2.95,
  floorY: 3.3,
  /** Cantilevered circular Wintergarten platform for the 2 cm C/30 Flak. */
  platformY: 3.05,
  platformCentreZ: -0.78,
  platformRadius: 1.48,
  bulwarkAftZ: 0.35,
  topFrontZ: 5.32,
  topHalfWidth: 1.32,
  skyPeriscopeZ: 2.55,
  attackPeriscopeZ: 1.45,
  uzoZ: 3.95,
  hatchZ: 3.05,
});

/** 8.8 cm pedestal about 3 m ahead of the bridge front (US Navy schematic plan view). */
export const DECK_GUN_Z = 8.2;
export const NET_CUTTER = Object.freeze({ peakZ: 28.6, peakY: 4.55, rearLegZ: 28.1, midT: 0.45 });
export const BOW_PLANES = Object.freeze({ z: 27.15, y: -3.05, chordM: 1.15, spanM: 1.75 });
/** Stern gear stations from the US Navy schematic profile: screws, then planes, rudders aftmost. */
export const PROPELLERS = Object.freeze({ z: -29.0, y: -2.95, x: 0.94, radius: 0.74, blades: 3 });
export const STERN_PLANES = Object.freeze({ z: -29.95, y: -2.95, chordM: 1.02, halfSpanM: 2.3 });
export const RUDDERS = Object.freeze({
  z: -30.95,
  x: 0.94,
  bottomY: -3.72,
  topY: -1.7,
  chordM: 1.18,
});
export const ANCHOR = Object.freeze({ side: 'starboard' as Side, z: 30.55, y: 0.55 });
export const STERN_WIRE_POST_Z = -31.0;

/** Exact model-aligned 533 mm torpedo muzzle coordinates for bow tubes I-IV. */
export const BOW_TORPEDO_DOORS = Object.freeze({
  muzzleLateralM: 0.31,
  muzzleForwardM: 29.55,
  muzzleDepthOffsetM: 1.35,
  muzzleInnerRadiusM: 0.242,
  muzzleRimRadiusM: 0.27,
  lowerMuzzleLateralM: 0.23,
  lowerMuzzleForwardM: 28.92,
  lowerMuzzleDepthOffsetM: 2.7,
  lowerMuzzleInnerRadiusM: 0.19,
  lowerMuzzleRimRadiusM: 0.214,
});

/**
 * Exterior bow shutter apertures & hull-hugging retraction vectors.
 * Proportioned to properly cover the 533 mm circular tube muzzles, recessed bays
 * and inner pressure doors, matching the surrounding Type VIIC bow hull curvature
 * and vent bands while retracting cleanly aft along the plating without wing-like protrusion.
 */
export const BOW_TORPEDO_ROWS = [
  {
    aftZ: 29.65,
    foreZ: 31.08,
    y: -BOW_TORPEDO_DOORS.muzzleDepthOffsetM,
    heightM: 0.7,
    tubeLateralM: BOW_TORPEDO_DOORS.muzzleLateralM,
    tubeForwardM: BOW_TORPEDO_DOORS.muzzleForwardM,
    innerRadiusM: BOW_TORPEDO_DOORS.muzzleInnerRadiusM,
    rimRadiusM: BOW_TORPEDO_DOORS.muzzleRimRadiusM,
    /** World aft/outboard hull-slope slide vector when fully retracted (metres). */
    retractDzM: -1.36,
    retractDxM: 0.272,
    names: { starboard: 'torpedoDoorStarboard', port: 'torpedoDoorPort' },
    innerNames: { starboard: 'torpedoInnerDoorStarboard', port: 'torpedoInnerDoorPort' },
  },
  {
    aftZ: 29.35,
    foreZ: 30.72,
    y: -BOW_TORPEDO_DOORS.lowerMuzzleDepthOffsetM,
    heightM: 0.68,
    tubeLateralM: BOW_TORPEDO_DOORS.lowerMuzzleLateralM,
    tubeForwardM: BOW_TORPEDO_DOORS.lowerMuzzleForwardM,
    innerRadiusM: BOW_TORPEDO_DOORS.lowerMuzzleInnerRadiusM,
    rimRadiusM: BOW_TORPEDO_DOORS.lowerMuzzleRimRadiusM,
    retractDzM: -1.2,
    retractDxM: 0.272,
    names: { starboard: 'torpedoDoorLowerStarboard', port: 'torpedoDoorLowerPort' },
    innerNames: { starboard: 'torpedoInnerDoorLowerStarboard', port: 'torpedoInnerDoorLowerPort' },
  },
] as const;

export const STERN_TORPEDO_SHUTTER = Object.freeze({
  name: 'torpedoDoorStern',
  z: -31.85,
  y: -1.77,
  radiusM: 0.3,
});

/** Restrained hull-parallel cant applied during bow shutter aft retraction (~2.1 deg). */
export const TORPEDO_SHUTTER_TRAVEL_RAD = 0.036;

/** Restrained vertical-hinge swing for stern Tube V circular shutter (~81 deg, clear of rudder). */
export const STERN_TORPEDO_SHUTTER_TRAVEL_RAD = 1.42;

/**
 * Staggered hydraulic open/close windows [start, end] in [0, 1] for each outer shutter.
 * Upper bow doors lead slightly, lower bow and stern Tube V follow with subtle real-world asymmetry.
 */
export const TORPEDO_SHUTTER_STAGGER: Readonly<Record<string, readonly [number, number]>> =
  Object.freeze({
    torpedoDoorStarboard: [0.0, 0.88],
    torpedoDoorPort: [0.03, 0.91],
    torpedoDoorLowerStarboard: [0.07, 0.96],
    torpedoDoorLowerPort: [0.1, 0.99],
    torpedoDoorStern: [0.05, 0.94],
  });

/**
 * Heavy hydraulic shutter kinematic profile:
 * 1. Initial unlatch / break-seal creep (0..0.14) against sea pressure;
 * 2. Weighty damped hydraulic swing (0.14..0.92);
 * 3. Subtle mechanical end-stop bumper settle (0.92..1.0), resting strictly at 0 or `travelRad`.
 */
export function torpedoShutterAngle(
  masterProgress: number,
  doorName: string,
  travelRad = TORPEDO_SHUTTER_TRAVEL_RAD,
): number {
  if (masterProgress <= 0) return 0;
  if (masterProgress >= 1) return travelRad;
  const [start, end] = TORPEDO_SHUTTER_STAGGER[doorName] ?? [0, 1];
  const u = Math.min(1, Math.max(0, (masterProgress - start) / Math.max(1e-6, end - start)));
  if (u <= 0) return 0;
  if (u >= 1) return travelRad;
  // Stage 1: break-seal unlatch creep (first 3.5% of travel).
  if (u < 0.14) {
    const k = u / 0.14;
    return travelRad * 0.035 * k * k * (2 - k);
  }
  // Stage 2: weighty S-curve hydraulic sweep against water drag.
  if (u < 0.92) {
    const k = (u - 0.14) / 0.78;
    const ease = k * k * k * (k * (k * 6 - 15) + 10);
    return travelRad * (0.035 + 0.965 * ease);
  }
  // Stage 3: tiny damped bumper recoil (~1.6 deg) settling onto the mechanical stop.
  const k = (u - 0.92) / 0.08;
  const bounce = 0.014 * Math.sin(k * Math.PI) * (1 - k);
  return travelRad * (1 + bounce);
}

// ---------------------------------------------------------------------------
// Free-flooding vents (AMP "Type VIIC Free-Flooding Vent Patterns"): counts per
// side are boat-specific where U 96 is listed, batch-inferred (U 93/U 94) otherwise.
// ---------------------------------------------------------------------------

export type VentShape = 'oval' | 'round';

export interface Vent {
  readonly side: Side;
  readonly z: number;
  readonly y: number;
  /** Size along the hull (z) and vertically, metres. */
  readonly length: number;
  readonly height: number;
  readonly shape: VentShape;
}

const VENT_SPACING_M = 0.62;
const MAIN_VENT = { length: 0.42, height: 0.095 };
const MEDIUM_VENT = { length: 0.34, height: 0.082 };

function row(
  side: Side,
  count: number,
  firstZ: number,
  stepZ: number,
  y: (z: number) => number,
  size: { length: number; height: number },
  shape: VentShape = 'oval',
): Vent[] {
  const out: Vent[] = [];
  for (let i = 0; i < count; i++) {
    const z = firstZ + i * stepZ;
    out.push({ side, z, y: y(z), length: size.length, height: size.height, shape });
  }
  return out;
}

function pairs(
  side: Side,
  count: number,
  fromZ: number,
  toZ: number,
  y: (z: number) => number,
  size: { length: number; height: number },
): Vent[] {
  const out: Vent[] = [];
  const pairCount = count / 2;
  const step = (toZ - fromZ) / Math.max(1, pairCount - 1);
  for (let p = 0; p < pairCount; p++) {
    const c = fromZ + p * step;
    for (const dz of [-0.17, 0.17])
      out.push({
        side,
        z: c + dz,
        y: y(c + dz),
        length: size.length,
        height: size.height,
        shape: 'oval',
      });
  }
  return out;
}

const belowDeck = (offset: number) => (z: number) => deckYAt(z) - offset;
const at = (y: number) => () => y;

function sideVents(side: Side): Vent[] {
  const vents: Vent[] = [];
  const drain = DRAINAGE_AREA[side];
  // Forward main group (port T20/B16, starboard T21/B14 for U 96), ending just ahead of
  // the drainage area; bottom row aft-aligned with the top row.
  const top = side === 'port' ? 20 : 21;
  const bottom = side === 'port' ? 16 : 14;
  const lastZ = drain.foreZ + 0.35;
  vents.push(...row(side, top, lastZ, VENT_SPACING_M, belowDeck(0.21), MAIN_VENT));
  vents.push(...row(side, bottom, lastZ, VENT_SPACING_M, belowDeck(0.39), MAIN_VENT));
  if (side === 'starboard') {
    // "Vent X": single vent above the top row, over the 12th vent from the front.
    const z12 = lastZ + (top - 12) * VENT_SPACING_M;
    vents.push({ side, z: z12, y: deckYAt(z12) - 0.07, ...MAIN_VENT, height: 0.07, shape: 'oval' });
  }
  // Curved line of 26 small round vents that replaced the breakwaters (U 96: unpaired),
  // above the forward part of the drainage area, outboard of the deck gun.
  for (let i = 0; i < 26; i++) {
    const t = i / 25;
    const z = DECK_GUN_Z + 2.7 - t * 5.4;
    const y = deckYAt(z) - 0.27 - 0.2 * Math.sin(t * Math.PI);
    const d = 0.065 + 0.03 * Math.sin(t * Math.PI);
    vents.push({ side, z, y, length: d, height: d, shape: 'round' });
  }
  // Evenly spaced horizontal medium flood slots along the upper casing above the drainage area,
  // matching the 0.62 m frame rhythm so they read as authentic continuous Type VIIC Flutschlitze.
  const midForeZ = DECK_GUN_Z - 3.35;
  const midAftZ = drain.aftZ + 0.5;
  const midCount = Math.floor((midForeZ - midAftZ) / VENT_SPACING_M) + 1;
  vents.push(...row(side, midCount, midForeZ, -VENT_SPACING_M, belowDeck(0.2), MEDIUM_VENT));
  // Three elongated vents just above the rear of the saddle tanks.
  vents.push(
    ...row(side, 3, SADDLE_TANK.aftZ + 0.2, 0.75, at(0.38), { length: 0.54, height: 0.095 }),
  );
  // Rear main group: unbroken line of 25 (earliest VIICs); rearmost almost circular.
  const rear = row(side, 25, -14.9, -0.6, belowDeck(0.35), MAIN_VENT);
  const last = rear.pop()!;
  rear.push({ ...last, length: 0.14 });
  vents.push(...rear);
  // Single vent above the line just forward of the exhaust outlet.
  vents.push({
    side,
    z: EXHAUST_Z + 0.75,
    y: deckYAt(EXHAUST_Z + 0.75) - 0.19,
    ...MAIN_VENT,
    shape: 'oval',
  });
  // Bow pattern B: 8 paired medium vents between the torpedo doors, ten double rows of
  // paired elongated vents above the upper doors.
  vents.push(...pairs(side, 8, 28.75, 31.0, at(-1.95), { length: 0.22, height: 0.075 }));
  vents.push(...pairs(side, 10, 28.35, 31.15, at(-0.86), { length: 0.18, height: 0.055 }));
  vents.push(...pairs(side, 10, 28.35, 31.15, at(-0.72), { length: 0.18, height: 0.055 }));
  // Twelve small circular vents well above the upper torpedo door (Germaniawerft: unpaired).
  vents.push(...row(side, 12, 28.2, 0.27, at(0.32), { length: 0.075, height: 0.075 }, 'round'));
  // Vents next to the stem: three to port (third offset), two to starboard.
  vents.push({ side, z: 32.0, y: -0.48, length: 0.22, height: 0.08, shape: 'oval' });
  vents.push({ side, z: 31.72, y: -0.48, length: 0.22, height: 0.08, shape: 'oval' });
  if (side === 'port')
    vents.push({ side, z: 31.44, y: -0.4, length: 0.22, height: 0.08, shape: 'oval' });
  // Behind the bow planes and along the stern quarters / overhang (matched to U-995 stern photos).
  vents.push(...row(side, 7, 26.45, -0.24, at(-2.35), { length: 0.19, height: 0.07 }));
  vents.push(...row(side, 7, 26.45, -0.24, at(-2.6), { length: 0.19, height: 0.07 }));
  // Lower aft bilge limber vents above the shaft bossings & forward of the propellers.
  vents.push(...row(side, 6, -27.55, -0.28, at(-1.62), { length: 0.19, height: 0.07 }));
  vents.push(...row(side, 6, -27.55, -0.28, at(-1.88), { length: 0.19, height: 0.07 }));
  // Upper light-grey stern casing vents (3 slots aft of rear main line) and lower rudder-bossing vents.
  vents.push(...row(side, 3, -29.85, -0.24, at(0.24), { length: 0.19, height: 0.07 }));
  // Clustered limber slots tucked directly above the rudder stock bossing in the dark stern curve.
  vents.push({ side, z: -31.82, y: -0.92, length: 0.21, height: 0.075, shape: 'oval' });
  vents.push({ side, z: -32.12, y: -0.92, length: 0.2, height: 0.075, shape: 'oval' });
  vents.push({ side, z: -31.95, y: -1.1, length: 0.21, height: 0.075, shape: 'oval' });
  return vents;
}

/** Diesel exhaust outlet (style 2), one per side above the rear vent line. */
export const EXHAUST_Z = -21.6;
export const EXHAUST = Object.freeze({ length: 0.55, height: 0.16, offsetBelowDeck: 0.18 });

let ventCache: readonly Vent[] | null = null;

export function vents(): readonly Vent[] {
  ventCache ??= Object.freeze([...sideVents('starboard'), ...sideVents('port')]);
  return ventCache;
}

// ---------------------------------------------------------------------------
// Math helpers.
// ---------------------------------------------------------------------------

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Monotone cubic (Fritsch-Carlson) interpolation; clamps outside the table. */
export function pchip(table: Table): (x: number) => number {
  const n = table.length;
  const xs = table.map(([x]) => x);
  const ys = table.map(([, y]) => y);
  const d: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1]! - ys[i]!) / (xs[i + 1]! - xs[i]!));
  for (let i = 0; i < n; i++) {
    if (i === 0) m.push(d[0] ?? 0);
    else if (i === n - 1) m.push(d[n - 2] ?? 0);
    else if (d[i - 1]! * d[i]! <= 0) m.push(0);
    else {
      const h0 = xs[i]! - xs[i - 1]!;
      const h1 = xs[i + 1]! - xs[i]!;
      const w1 = 2 * h1 + h0;
      const w2 = h1 + 2 * h0;
      m.push((w1 + w2) / (w1 / d[i - 1]! + w2 / d[i]!));
    }
  }
  return (x: number): number => {
    if (x <= xs[0]!) return ys[0]!;
    if (x >= xs[n - 1]!) return ys[n - 1]!;
    let i = 0;
    while (x > xs[i + 1]!) i++;
    const h = xs[i + 1]! - xs[i]!;
    const t = (x - xs[i]!) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * ys[i]! +
      (t3 - 2 * t2 + t) * h * m[i]! +
      (-2 * t3 + 3 * t2) * ys[i + 1]! +
      (t3 - t2) * h * m[i + 1]!
    );
  };
}
