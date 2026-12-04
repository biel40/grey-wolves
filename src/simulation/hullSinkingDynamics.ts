import {
  BATHYMETRY_PRESETS,
  DEFAULT_BATHYMETRY_CONFIG,
  getSeabedDepthAt,
  type BathymetryConfig,
} from './bathymetry.ts';
import { HULL_DYNAMICS_TUNING as T } from './config.ts';
import { clamp, DEG_TO_RAD } from './math.ts';
import {
  jointZ,
  type HullStructureLayout,
  type ShipStructureState,
  type StructuralHit,
} from './structuralDamage.ts';
import type { NavalShipState } from './types.ts';
import { getVesselClassConfig } from './vesselClasses.ts';

/** Local transform around a waterline pivot, applied on top of the ship's position and heading. */
export interface HullBodyPose {
  active: boolean;
  /** Positive below the design waterline. */
  sinkM: number;
  /** Positive bow down. */
  pitchRad: number;
  /** Positive starboard down. */
  rollRad: number;
  pivotZ: number;
  zShift: number;
  yawRad: number;
  topM: number;
  submerged: boolean;
  resting: boolean;
  sinkRateMps: number;
}

interface HullBodyState extends Readonly<HullBodyPose> {
  readonly pitchRate: number;
  readonly rollRate: number;
  readonly driftMps: number;
  readonly touchingBed: boolean;
}

/** Fixed-tick state shared by combat, rendering and wreck retirement. */
export interface HullMotionState {
  readonly aft: HullBodyState;
  readonly fore: HullBodyState | null;
  readonly brokenJoint: number;
  readonly secondsSinceBreak: number;
  readonly allSubmerged: boolean;
  readonly allResting: boolean;
}

const INTACT_BODY: HullBodyState = Object.freeze({
  active: true,
  sinkM: 0,
  pitchRad: 0,
  rollRad: 0,
  pivotZ: 0,
  zShift: 0,
  yawRad: 0,
  topM: T.topHeightM,
  submerged: false,
  resting: false,
  sinkRateMps: 0,
  pitchRate: 0,
  rollRate: 0,
  driftMps: 0,
  touchingBed: false,
});

const INTACT_MOTION: HullMotionState = Object.freeze({
  aft: INTACT_BODY,
  fore: null,
  brokenJoint: -1,
  secondsSinceBreak: 0,
  allSubmerged: false,
  allResting: false,
});

function springRate(
  value: number,
  velocity: number,
  target: number,
  omega: number,
  dtS: number,
): number {
  return velocity + (omega * omega * (target - value) - 2 * T.damping * omega * velocity) * dtS;
}

function smooth01(value: number): number {
  const x = clamp(value, 0, 1);
  return x * x * (3 - 2 * x);
}

/** World Y of a hull point at the ship's mean waterline, ignoring the cosmetic wave displacement. */
export function hullPointY(body: Readonly<HullBodyPose>, x: number, y: number, z: number): number {
  return (
    (y * Math.cos(body.rollRad) - x * Math.sin(body.rollRad)) * Math.cos(body.pitchRad) -
    (z - body.pivotZ) * Math.sin(body.pitchRad) -
    body.sinkM
  );
}

function splitAt(motion: HullMotionState, brokenJoint: number): HullMotionState {
  if (brokenJoint < 0 || motion.fore) return motion;
  // Both bodies start with exactly the same transform and velocities as the connected hull.
  return {
    ...motion,
    brokenJoint,
    aft: { ...motion.aft, driftMps: -T.separationSpeedMps },
    fore: { ...motion.aft, driftMps: T.separationSpeedMps },
  };
}

/** A hit imparts motion in simulation time, even when no render frame sees the explosion. */
export function kickHullMotion(ship: NavalShipState, hit: StructuralHit): HullMotionState {
  const motion = ship.hullMotion ?? INTACT_MOTION;
  const layout = getVesselClassConfig(ship.shipClass).structure;
  if (!layout || !ship.structure) return motion;
  const j = ship.structure.brokenJoint;
  const kickFore = motion.fore !== null && hit.localZ > jointZ(layout, j);
  const target = kickFore ? motion.fore! : motion.aft;
  if (target.resting) return motion;
  const power = clamp(hit.power, 0.2, 2);
  const side = hit.localX >= 0 ? 1 : -1;
  const kicked = {
    ...target,
    sinkRateMps: target.sinkRateMps - T.kickHeaveMps * power,
    rollRate: target.rollRate - side * T.kickRollRadPerS * power,
    pitchRate:
      target.pitchRate -
      clamp((hit.localZ - target.pivotZ) / layout.halfLengthM, -1, 1) * T.kickPitchRadPerS * power,
  };
  return splitAt(kickFore ? { ...motion, fore: kicked } : { ...motion, aft: kicked }, j);
}

/** Integrates buoyancy and attitude of each connected body. No render clock or despawn timer. */
export function stepHullMotion(
  ship: NavalShipState,
  dtS: number,
  bathymetry: BathymetryConfig = DEFAULT_BATHYMETRY_CONFIG,
): HullMotionState | undefined {
  const layout = getVesselClassConfig(ship.shipClass).structure;
  const structure = ship.structure;
  if (!layout || !structure || (!ship.hullMotion && ship.damageState === 'intact')) return;
  if (!ship.hullMotion && ship.damageState === 'sunk' && structure.hits === 0) return;
  let motion = splitAt(ship.hullMotion ?? INTACT_MOTION, structure.brokenJoint);
  if (motion.allResting || !(dtS > 0)) return motion;
  const steps = Math.ceil(dtS / T.maxStepS);
  const h = dtS / steps;
  const j = motion.brokenJoint;
  const last = layout.sections.length - 1;
  for (let i = 0; i < steps; i++) {
    const since = motion.fore ? motion.secondsSinceBreak + h : 0;
    const aft = stepBody(
      motion.aft,
      ship,
      layout,
      structure,
      0,
      j < 0 ? last : j,
      since,
      h,
      bathymetry,
    );
    const fore = motion.fore
      ? stepBody(motion.fore, ship, layout, structure, j + 1, last, since, h, bathymetry)
      : null;
    motion = {
      aft,
      fore,
      brokenJoint: j,
      secondsSinceBreak: since,
      allSubmerged: aft.submerged && (!fore || fore.submerged),
      allResting: aft.resting && (!fore || fore.resting),
    };
    if (motion.allResting) break;
  }
  return motion;
}

function stepBody(
  body: HullBodyState,
  ship: NavalShipState,
  layout: HullStructureLayout,
  structure: ShipStructureState,
  first: number,
  last: number,
  secondsSinceBreak: number,
  dtS: number,
  bathymetry: BathymetryConfig,
): HullBodyState {
  if (body.resting) return body;
  const lo = layout.sections[first]!.zMinM;
  const hi = layout.sections[last]!.zMaxM;
  const middle = (lo + hi) / 2;
  const halfLength = (hi - lo) / 2;
  let water = 0;
  let share = 0;
  let displacementMoment = 0;
  let floodMoment = 0;
  let rollMoment = 0;
  for (let i = first; i <= last; i++) {
    const lay = layout.sections[i]!;
    const sec = structure.sections[i]!;
    const w = lay.buoyancyShare * sec.flooding * layout.floodCapacityScale;
    const centre = (lay.zMinM + lay.zMaxM) / 2;
    share += lay.buoyancyShare;
    displacementMoment += lay.buoyancyShare * centre;
    water += w;
    floodMoment += w * centre;
    rollMoment += w * sec.floodSide;
  }
  const buoyancyCentre = share > 0 ? displacementMoment / share : middle;
  const pitchMoment = (floodMoment - water * buoyancyCentre) / halfLength;
  const reserve = Math.max(Number.EPSILON, share * layout.reserveBuoyancy);
  const ratio = water / reserve;
  const afloatTrim = T.maxAfloatTrimDeg * clamp(pitchMoment / reserve, -1, 1);
  const afloatList = T.maxAfloatListDeg * clamp(rollMoment / reserve, -1, 1);
  const capsizing = structure.lossCause === 'capsized' && structure.brokenJoint < 0;
  const plunge = smooth01((body.sinkM - ship.hull.freeboardM) / T.plungeDepthM);
  const brokenEnd = structure.brokenJoint < 0 ? 0 : first === 0 ? 1 : -1;
  const hinge = brokenEnd * T.hingeDeg * smooth01(secondsSinceBreak / T.hingeBuildS);
  const plungeTrim = brokenEnd
    ? brokenEnd * T.brokenPlungeDeg
    : clamp(pitchMoment / reserve, -1, 1) * T.plungeTrimDeg;
  const trimTarget = body.touchingBed
    ? 0
    : (afloatTrim + hinge) * (1 - plunge) + plungeTrim * plunge;
  const bedRollDeg = Math.abs(body.rollRad) > Math.PI / 2 ? Math.sign(body.rollRad) * 180 : 0;
  const listTarget = body.touchingBed
    ? bedRollDeg
    : capsizing
      ? T.capsizeRollDeg * (Math.sign(rollMoment) || 1)
      : afloatList;
  const pivotTarget = first === 0 && structure.brokenJoint < 0 ? 0 : buoyancyCentre;
  const pivot = body.pivotZ + (pivotTarget - body.pivotZ) * (1 - Math.exp(-dtS / T.pivotTauS));
  const pitchRate = springRate(
    body.pitchRad,
    body.pitchRate,
    trimTarget * DEG_TO_RAD,
    T.attitudeOmega,
    dtS,
  );
  const rollRate = springRate(
    body.rollRad,
    body.rollRate,
    listTarget * DEG_TO_RAD,
    T.attitudeOmega,
    dtS,
  );

  // The damaged body settles until submerged volume cannot support its own weight.
  // Excess water weight drives descent against quadratic drag from then on.
  const sinkRate =
    ratio <= 1
      ? springRate(body.sinkM, body.sinkRateMps, ship.hull.freeboardM * ratio, T.heaveOmega, dtS)
      : body.sinkRateMps +
        (T.descentAccelMps2 * (ratio - 1) -
          T.waterDragPerM * body.sinkRateMps * Math.abs(body.sinkRateMps)) *
          dtS;
  const next = {
    ...body,
    pitchRad: body.pitchRad + pitchRate * dtS,
    rollRad: body.rollRad + rollRate * dtS,
    pitchRate,
    rollRate,
    pivotZ: pivot,
    zShift: body.zShift + body.driftMps * dtS,
    driftMps:
      body.driftMps * Math.exp(-(body.touchingBed ? T.bedDragPerS : T.separationDragPerS) * dtS),
    sinkM: body.sinkM + sinkRate * dtS,
    sinkRateMps: sinkRate,
  };
  const radius = Math.max(Math.abs(lo - next.pivotZ), Math.abs(hi - next.pivotZ));
  const lowestPossibleDepth =
    next.sinkM +
    radius +
    Math.hypot(ship.hull.halfBeamM, Math.max(ship.hull.draughtM, ship.hull.freeboardM));
  if (body.touchingBed || lowestPossibleDepth >= minimumSeabedDepth(bathymetry)) {
    const penetration = seabedPenetration(next, ship, lo, hi, bathymetry);
    if (body.touchingBed || penetration >= 0) {
      next.sinkM -= penetration;
      next.touchingBed = true;
      next.sinkRateMps = (next.sinkM - body.sinkM) / dtS;
      // The first point arrests the plunge. The rest of the body's weight then settles
      // onto the floor while its contact point moves with its attitude.
      const angleTolerance = T.bedSettleDeg * DEG_TO_RAD;
      const rateTolerance = T.bedSettleDegPerS * DEG_TO_RAD;
      next.resting =
        body.touchingBed &&
        Math.abs(next.pitchRad) < angleTolerance &&
        Math.abs(next.rollRad - bedRollDeg * DEG_TO_RAD) < angleTolerance &&
        Math.abs(next.pitchRate) < rateTolerance &&
        Math.abs(next.rollRate) < rateTolerance;
      if (next.resting) next.sinkRateMps = 0;
    }
  }
  const rise = ship.hull.halfBeamM * Math.abs(Math.sin(next.rollRad) * Math.cos(next.pitchRad));
  next.topM =
    Math.max(
      hullPointY(next, 0, ship.hull.freeboardM, lo),
      hullPointY(next, 0, ship.hull.freeboardM, hi),
      hullPointY(next, 0, -ship.hull.draughtM, lo),
      hullPointY(next, 0, -ship.hull.draughtM, hi),
    ) + rise;
  if (layout.topside) {
    for (const point of layout.topside) {
      if (point.z >= lo && point.z <= hi) {
        next.topM = Math.max(next.topM, hullPointY(next, 0, point.y, point.z));
      }
    }
  }
  next.submerged = next.topM < -T.submergeMarginM;
  return next;
}

function minimumSeabedDepth(bathymetry: BathymetryConfig): number {
  if (bathymetry.overrideDepthM === undefined || !Number.isFinite(bathymetry.overrideDepthM)) {
    return BATHYMETRY_PRESETS[bathymetry.preset].minDepthM;
  }
  return (bathymetry.reliefScale ?? 1) <= 0 ? Math.max(12, bathymetry.overrideDepthM) : 10;
}

/** First support point against the same procedural bed used by the ocean and submarine. */
function seabedPenetration(
  body: Readonly<HullBodyPose>,
  ship: NavalShipState,
  lo: number,
  hi: number,
  bathymetry: BathymetryConfig,
): number {
  const sinHeading = Math.sin(ship.headingDeg * DEG_TO_RAD);
  const cosHeading = Math.cos(ship.headingDeg * DEG_TO_RAD);
  const sinPitch = Math.sin(body.pitchRad);
  const cosPitch = Math.cos(body.pitchRad);
  const sinRoll = Math.sin(-body.rollRad);
  const cosRoll = Math.cos(body.rollRad);
  let penetration = -Infinity;
  // Sample keel and both bilges at the ends and midspan of the body.
  for (let i = 0; i < 3; i++) {
    const arm = lo + ((hi - lo) * i) / 2 - body.pivotZ;
    for (let side = -1; side <= 1; side++) {
      const beam = side * ship.hull.halfBeamM;
      const keel = cosRoll >= 0 ? (side === 0 ? -ship.hull.draughtM : 0) : ship.hull.freeboardM;
      const rolledX = beam * cosRoll - keel * sinRoll;
      const rolledY = beam * sinRoll + keel * cosRoll;
      const z = rolledY * sinPitch + arm * cosPitch + body.pivotZ + body.zShift;
      const y = rolledY * cosPitch - arm * sinPitch - body.sinkM;
      const worldX = ship.positionM.x + rolledX * cosHeading + z * sinHeading;
      const worldZ = ship.positionM.z - rolledX * sinHeading + z * cosHeading;
      penetration = Math.max(penetration, -y - getSeabedDepthAt(worldX, worldZ, bathymetry));
    }
  }
  return penetration;
}
