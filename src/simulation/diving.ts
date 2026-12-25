import type { DiveConfig } from './config.ts';
import { RAD_TO_DEG, clamp, moveToward } from './math.ts';
import type { DiveDynamics, DiveState } from './types.ts';

/**
 * Vertical dynamics of the boat: ballast, buoyancy, hydroplanes, trim/heel and the dive
 * state machine (model described on `DiveConfig`). Pure and deterministic; integrated
 * with semi-implicit Euler at the simulation's fixed step.
 */

export interface DiveStepResult {
  readonly depthM: number;
  readonly dive: DiveDynamics;
}

/** Optional pressure-damage and implosion modifiers applied to vertical dynamics. */
export interface DiveModifiers {
  /** Remaining hydroplane / trim authority in [0, 1] (default 1). */
  readonly controlAuthority?: number;
  /** Ballast flood/blow rate scale in (0, 1] (degraded by combat diving-system damage, default 1). */
  readonly ballastRateScale?: number;
  /** Extra downward acceleration from water ingress or implosion negative buoyancy, m/s^2. */
  readonly extraSinkAccelMps2?: number;
  /** Persistent restrained list bias from severe flooding/hull damage, deg (+ = starboard). */
  readonly damageListDeg?: number;
  /** Persistent restrained heavy trim bias from severe flooding/hull damage, deg (+ = bow down). */
  readonly damageTrimDeg?: number;
  /** Roll/pitch stability recovery stiffness scale in [0.55, 1] (lower = slower damped recovery). */
  readonly stabilityDampingScale?: number;
  /** Temporary depth-hold planesman authority scale in [0.1, 1] during blast shock recovery (default 1). */
  readonly depthHoldScale?: number;
  /** True after catastrophic hull implosion: disables planesman and sinks wreck to the seabed. */
  readonly imploded?: boolean;
}

/** Phases in which the boat is (or is becoming) submerged and the diesels are stopped. */
export function isSubmergedPhase(phase: DiveState): boolean {
  return phase !== 'surfaced';
}

/** Initial dynamics consistent with a resting keel depth (surfaced at trim, or holding depth). */
export function createDiveDynamics(depthM: number, cfg: DiveConfig): DiveDynamics {
  const surfaced = depthM <= cfg.surfacedDraughtM + cfg.reserveBuoyancyHeightM;
  return {
    phase: surfaced ? 'surfaced' : 'submerged',
    phaseTimeS: 0,
    emergency: false,
    verticalSpeedMps: 0,
    ballast: surfaced ? 0 : 1,
    pitchDeg: 0,
    pitchRateDegPerS: 0,
    rollDeg: 0,
    rollRateDegPerS: 0,
    planeAngle: 0,
    bowPlaneAngle: 0,
    sternPlaneAngle: 0,
  };
}

/** Fraction of the reserve buoyancy volume under water: <0 above trim, 1 once awash. */
export function reserveImmersion(depthM: number, cfg: DiveConfig): number {
  return clamp((depthM - cfg.surfacedDraughtM) / cfg.reserveBuoyancyHeightM, -1, 1);
}

/** Orders are 0 (surface) or at least periscope depth. */
export function normalizeDepthOrder(depthM: number, cfg: DiveConfig, maxDepthM: number): number {
  if (!(depthM > 0)) return 0;
  return clamp(Math.max(depthM, cfg.minSubmergedDepthM), 0, maxDepthM);
}

function brakingDistanceM(verticalSpeedMps: number, cfg: DiveConfig): number {
  return (verticalSpeedMps * verticalSpeedMps) / (2 * cfg.brakingAccelMps2);
}

function isSettled(errorM: number, verticalSpeedMps: number, cfg: DiveConfig): boolean {
  return (
    Math.abs(errorM) <= cfg.depthToleranceM &&
    Math.abs(verticalSpeedMps) <= cfg.settledVerticalSpeedMps
  );
}

/** Phase while a submerged depth is ordered (diving, alarm dive, rising, leveling off, holding). */
function submergedPhase(
  current: DiveState,
  errorM: number,
  verticalSpeedMps: number,
  emergency: boolean,
  cfg: DiveConfig,
): DiveState {
  const absError = Math.abs(errorM);
  // Hysteresis: a holding boat keeps "submerged" for small drift.
  if (current === 'submerged' && absError <= cfg.depthToleranceM * 2) return 'submerged';
  if (isSettled(errorM, verticalSpeedMps, cfg)) return 'submerged';
  const levelBand = brakingDistanceM(verticalSpeedMps, cfg) + cfg.levelOffMarginM;
  const approaching =
    Math.sign(verticalSpeedMps) === Math.sign(errorM) ||
    Math.abs(verticalSpeedMps) <= cfg.settledVerticalSpeedMps;
  const band = current === 'levelingOff' ? levelBand + cfg.levelOffMarginM * 2 : levelBand;
  if (absError <= band && (approaching || current === 'levelingOff')) return 'levelingOff';
  if (errorM > 0) return emergency ? 'crashDiving' : 'diving';
  return 'ascending';
}

function nextPhase(
  dive: DiveDynamics,
  depthM: number,
  targetDepthM: number,
  cfg: DiveConfig,
): DiveState {
  const wantSubmerged = targetDepthM > 0;
  const error = targetDepthM - depthM;
  const w = dive.verticalSpeedMps;
  switch (dive.phase) {
    case 'surfaced':
      if (!wantSubmerged) return 'surfaced';
      return dive.emergency ? 'crashDiving' : 'preparingDive';
    case 'preparingDive':
      if (!wantSubmerged) return 'surfaced';
      if (dive.emergency) return 'crashDiving';
      return dive.phaseTimeS >= cfg.diveSetupS ? 'diving' : 'preparingDive';
    case 'surfacing': {
      // Reversal: the crew is at diving stations, so the vents reopen at once.
      if (wantSubmerged) return submergedPhase('diving', error, w, dive.emergency, cfg);
      const atTrim = isSettled(depthM - cfg.surfacedDraughtM, w, cfg) && dive.ballast <= 0.02;
      return atTrim ? 'surfaced' : 'surfacing';
    }
    default:
      if (!wantSubmerged) return 'surfacing';
      return submergedPhase(dive.phase, error, w, dive.emergency, cfg);
  }
}

function ballastTarget(phase: DiveState, depthM: number, ballast: number, cfg: DiveConfig): number {
  if (phase === 'surfaced' || phase === 'preparingDive') return 0;
  // Surfacing: rise on the planes to the blow depth, then blow (and keep blowing once begun).
  if (phase === 'surfacing') return depthM > cfg.blowStartDepthM && ballast >= 1 ? 1 : 0;
  return 1;
}

/** Vertical hull drag as an acceleration opposing the motion (positive opposes diving). */
function dragAccel(verticalSpeedMps: number, immersion: number, cfg: DiveConfig): number {
  const linear = cfg.surfaceHeaveDampingPerS * (1 - immersion) + cfg.linearDragPerS;
  return (
    linear * verticalSpeedMps +
    cfg.quadraticDragPerM * verticalSpeedMps * Math.abs(verticalSpeedMps)
  );
}

/**
 * Advances the vertical state by `dtS`.
 * @param turnRateDegPerS signed heading change rate (positive = to starboard), for heel.
 */
export function stepDive(
  dive: DiveDynamics,
  depthM: number,
  targetDepthM: number,
  speedMps: number,
  turnRateDegPerS: number,
  cfg: DiveConfig,
  maxDepthM: number,
  dtS: number,
  modifiers?: DiveModifiers,
): DiveStepResult {
  // Imploded wreck: propulsion & diving controls lost, negative buoyancy pulls hull to the seabed.
  if (modifiers?.imploded) {
    const w = dive.verticalSpeedMps;
    const sinkAccel = Math.max(0.15, modifiers.extraSinkAccelMps2 ?? 0.42);
    const drag = dragAccel(w, 1, cfg);
    const verticalSpeedMps = w + (sinkAccel - drag) * dtS;
    const nextDepthM = Math.max(0, depthM + verticalSpeedMps * dtS);
    const pitch = secondOrder(dive.pitchDeg, dive.pitchRateDegPerS, 14, 0.35, dtS);
    const roll = secondOrder(dive.rollDeg, dive.rollRateDegPerS, 18, 0.3, dtS);
    return {
      depthM: nextDepthM,
      dive: {
        phase: 'diving',
        phaseTimeS: dive.phaseTimeS + dtS,
        emergency: false,
        verticalSpeedMps,
        ballast: 1,
        pitchDeg: pitch.value,
        pitchRateDegPerS: pitch.rate,
        rollDeg: roll.value,
        rollRateDegPerS: roll.rate,
        planeAngle: 0,
        // Hydraulics lost with the hull: the planes stay where they were.
        bowPlaneAngle: dive.bowPlaneAngle,
        sternPlaneAngle: dive.sternPlaneAngle,
      },
    };
  }

  // 1. State machine.
  const phase = nextPhase(dive, depthM, targetDepthM, cfg);
  const phaseTimeS = phase === dive.phase ? dive.phaseTimeS + dtS : 0;
  let emergency = dive.emergency;
  if (phase === 'submerged' || phase === 'surfaced' || phase === 'surfacing') emergency = false;

  // 2. Main ballast.
  const target = ballastTarget(phase, depthM, dive.ballast, cfg);
  const ballastScale = clamp(modifiers?.ballastRateScale ?? 1, 0.25, 1);
  const ballastRate =
    (target > dive.ballast
      ? emergency
        ? cfg.crashFloodRatePerS
        : cfg.floodRatePerS
      : cfg.blowRatePerS) * ballastScale;
  const ballast = moveToward(dive.ballast, target, ballastRate * dtS);

  // 3. Forces.
  const w = dive.verticalSpeedMps;
  const reserve = reserveImmersion(depthM, cfg);
  const immersion = clamp(reserve, 0, 1);
  const extraSink = Math.max(0, modifiers?.extraSinkAccelMps2 ?? 0);
  const buoyancy = cfg.buoyancyAccelMps2 * (ballast - reserve) + extraSink;
  const drag = dragAccel(w, immersion, cfg);

  // 4. Planesman: braking-curve speed order tracked within the planes' authority.
  const submergedOrder = phase !== 'surfaced' && phase !== 'preparingDive' && phase !== 'surfacing';
  const holdDepthM = submergedOrder ? targetDepthM : cfg.surfacedDraughtM;
  const error = holdDepthM - depthM;
  const speedFactor = clamp(Math.abs(speedMps) / cfg.fullPlaneSpeedMps, 0, 1);
  const planes = (emergency ? cfg.crashPlaneAccelMps2 : cfg.planeAccelMps2) * speedFactor;
  const controlAuth = clamp(modifiers?.controlAuthority ?? 1, 0.2, 1);
  // During transient underwater blast recovery, temporarily ease automatic depth-keeping
  // so planes do not immediately erase blast heave displacement; emergency dives retain override.
  const holdScale = emergency ? 1 : clamp(modifiers?.depthHoldScale ?? 1, 0.1, 1);
  const authority =
    (planes + cfg.trimAccelMps2) *
    (cfg.surfacePlaneFactor + (1 - cfg.surfacePlaneFactor) * immersion) *
    controlAuth *
    holdScale;
  const rateLimit =
    (error > 0 ? (emergency ? cfg.maxCrashDiveRateMps : cfg.maxDiveRateMps) : cfg.maxRiseRateMps) *
    (cfg.restRateFactor + (1 - cfg.restRateFactor) * speedFactor);
  const absError = Math.abs(error);
  const desiredW =
    Math.sign(error) *
    Math.min(
      rateLimit,
      Math.sqrt(2 * cfg.brakingAccelMps2 * absError),
      cfg.depthGainPerS * absError,
    );
  const control = clamp(
    cfg.verticalSpeedGainPerS * (desiredW - w) + drag - buoyancy,
    -authority,
    authority,
  );
  const planeAngle = authority > 0 ? control / authority : 0;
  // The planes act through their actuators (slewing toward the order); the trim pumps act on
  // the order directly. Both trim and depth follow what the planes actually do.
  const actuators = stepPlanes(dive, planeAngle, cfg, dtS);
  const actualPlanes = (actuators.bowPlaneAngle + actuators.sternPlaneAngle) / 2;
  const planeShare = planes + cfg.trimAccelMps2 > 0 ? planes / (planes + cfg.trimAccelMps2) : 0;
  const delivered = authority * (planeAngle * (1 - planeShare) + actualPlanes * planeShare);

  // 5. Integrate (semi-implicit Euler).
  let verticalSpeedMps = w + (buoyancy + delivered - drag) * dtS;
  let nextDepthM = depthM + verticalSpeedMps * dtS;
  if (extraSink <= 0 && nextDepthM > maxDepthM) {
    nextDepthM = maxDepthM;
    verticalSpeedMps = Math.min(verticalSpeedMps, 0);
  } else if (nextDepthM < 0) {
    nextDepthM = 0;
    verticalSpeedMps = Math.max(verticalSpeedMps, 0);
  }

  // 6. Trim follows the flight path, the planes, and any restrained flooding/damage bias; critically damped second order.
  const stabScale = clamp(modifiers?.stabilityDampingScale ?? 1, 0.55, 1);
  const damageTrimDeg = clamp(modifiers?.damageTrimDeg ?? 0, -6, 10);
  const pitchSpeed = Math.max(Math.abs(speedMps), cfg.minPitchSpeedMps);
  const pitchTarget = clamp(
    cfg.pitchCouplingGain * Math.atan2(verticalSpeedMps, pitchSpeed) * RAD_TO_DEG +
      cfg.planePitchDeg * actualPlanes * immersion +
      (phase === 'crashDiving' ? cfg.crashTrimDeg : 0) +
      damageTrimDeg,
    -cfg.maxRisePitchDeg,
    emergency ? cfg.maxCrashPitchDeg : cfg.maxDivePitchDeg,
  );
  const pitch = secondOrder(
    dive.pitchDeg,
    dive.pitchRateDegPerS,
    pitchTarget,
    cfg.pitchResponseRadPerS * stabScale,
    dtS,
  );

  // 7. Heel: outward in a surfaced turn, slightly inward when deep (sail effect), plus restrained damage list.
  const damageListDeg = clamp(modifiers?.damageListDeg ?? 0, -12, 12);
  const heelLimitDeg = Math.min(16, cfg.maxHeelDeg + Math.abs(damageListDeg));
  const heelTarget = clamp(
    -cfg.heelPerTurnRateDeg * turnRateDegPerS * (1 - 1.6 * immersion) + damageListDeg,
    -heelLimitDeg,
    heelLimitDeg,
  );
  const roll = secondOrder(
    dive.rollDeg,
    dive.rollRateDegPerS,
    heelTarget,
    cfg.rollResponseRadPerS * stabScale,
    dtS,
  );

  return {
    depthM: nextDepthM,
    dive: {
      phase,
      phaseTimeS,
      emergency,
      verticalSpeedMps,
      ballast,
      pitchDeg: pitch.value,
      pitchRateDegPerS: pitch.rate,
      rollDeg: roll.value,
      rollRateDegPerS: roll.rate,
      planeAngle,
      ...actuators,
    },
  };
}

/**
 * Plane actuators: the bow planes slew toward the planesman's order; the stern planesman
 * follows the same order but also checks the swing in trim (bow pitching down -> rise).
 */
function stepPlanes(
  dive: DiveDynamics,
  order: number,
  cfg: DiveConfig,
  dtS: number,
): { readonly bowPlaneAngle: number; readonly sternPlaneAngle: number } {
  const sternOrder = clamp(
    order - cfg.sternPlanePitchDampingPerDegPerS * dive.pitchRateDegPerS,
    -1,
    1,
  );
  return {
    bowPlaneAngle: moveToward(dive.bowPlaneAngle, order, cfg.bowPlaneSlewPerS * dtS),
    sternPlaneAngle: moveToward(dive.sternPlaneAngle, sternOrder, cfg.sternPlaneSlewPerS * dtS),
  };
}

/** One step of a critically damped spring toward `target`. */
function secondOrder(
  value: number,
  rate: number,
  target: number,
  naturalRadPerS: number,
  dtS: number,
): { readonly value: number; readonly rate: number } {
  const accel = naturalRadPerS * naturalRadPerS * (target - value) - 2 * naturalRadPerS * rate;
  const nextRate = rate + accel * dtS;
  return { value: value + nextRate * dtS, rate: nextRate };
}
