import { MPS_PER_KNOT, WATTS_PER_HP, clamp, moveToward } from './math.ts';
import type { SubmarineClassData } from './typeVIIC.ts';

/**
 * Propulsion and longitudinal hydrodynamics (light-sim). An engine order sets a shaft regime,
 * never a speed: shafts spin up/down at finite rates, the screws push with
 * `T = kt * rpm * |rpm|`, the hull resists with `k1 * u + k2 * u * |u|` (plus a turning
 * penalty), and the boat's effective mass integrates the difference. The hull model is
 * calibrated so full diesel power holds the documented surfaced top speed and full electric
 * power the submerged one.
 */

/** Telegraph orders, back emergency to ahead flank (Silent Hunter III naming). */
export const ENGINE_ORDER_IDS = [
  'backEmergency',
  'backStandard',
  'backOneThird',
  'backSlow',
  'allStop',
  'aheadSlow',
  'aheadOneThird',
  'aheadStandard',
  'aheadFull',
  'aheadFlank',
] as const;

export type EngineOrderId = (typeof ENGINE_ORDER_IDS)[number];

/** Diesels drive the shafts only while surfaced; electric motors in every other phase. */
export type PropulsionMode = 'diesel' | 'electric';

export interface DriveConfig {
  /** Shaft acceleration while the regime asks for more revolutions, rpm/s. */
  readonly spinUpRpmPerS: number;
  /** Shaft deceleration while the regime asks for fewer revolutions, rpm/s. */
  readonly spinDownRpmPerS: number;
  /** Steady speed each order is set up for in this mode, knots (negative astern). */
  readonly orderSpeedKn: Readonly<Record<EngineOrderId, number>>;
}

export interface PropulsionConfig {
  /** Documented boat the hull model is calibrated on (masses, power, top speeds). */
  readonly boat: SubmarineClassData;
  /** Shaft rpm at full diesel power. Gameplay estimate: the source states no rpm. */
  readonly dieselMaxRpm: number;
  /** Share of shaft power that becomes thrust at top speed (screw and hull efficiency). */
  readonly propulsiveEfficiency: number;
  /** Astern thrust per rpm² relative to ahead (the screws work poorly backwards). */
  readonly asternThrustFactor: number;
  /** Seconds the shafts rest at zero before turning the other way (declutch and reverse). */
  readonly reversalDwellS: number;
  readonly diesel: DriveConfig;
  readonly electric: DriveConfig;
  /** Linear (skin-friction) resistance, N per m/s: lets a coasting boat come to rest. */
  readonly linearDragNPerMps: number;
  /** Quadratic resistance multiplier while moving stern first. */
  readonly asternDragFactor: number;
  /** Water carried along in surge, as a fraction of displacement. */
  readonly addedMassFraction: number;
  /** Turning resistance: factor × effective mass × |yaw rate| × speed. */
  readonly turnDragFactor: number;
  /** With the shafts stopped, below this speed the boat is at rest, m/s. */
  readonly restSpeedMps: number;
  /** Speed loss once the pressure hull has imploded, m/s². */
  readonly implodedBrakeMps2: number;
}

/** Propulsion part of the submarine state: the single source of truth for orders and shafts. */
export interface PropulsionState {
  /** Telegraph order, or null when a speed in knots was ordered instead. */
  readonly engineOrder: EngineOrderId | null;
  /** Speed order used while `engineOrder` is null, m/s. */
  readonly orderedSpeedMps: number;
  readonly mode: PropulsionMode;
  /** Revolutions the regime asks for (both shafts), signed: negative astern. */
  readonly targetRpm: number;
  /** Actual shaft revolutions (both shafts turn together), signed. */
  readonly rpm: number;
  /** Seconds left before reversed shafts may start turning. */
  readonly reversalHoldS: number;
  /** Last step's screw thrust, hull resistance (N) and surge acceleration (m/s²). */
  readonly thrustN: number;
  readonly resistanceN: number;
  readonly accelerationMps2: number;
}

interface HullModel {
  readonly kt: number;
  readonly electricMaxRpm: number;
  readonly maxThrustN: number;
  readonly k2Surfaced: number;
  readonly k2Submerged: number;
  readonly massSurfacedKg: number;
  readonly massSubmergedKg: number;
}

const models = new WeakMap<PropulsionConfig, HullModel>();

/** Calibrated screw and hull coefficients for a configuration (computed once). */
export function hullModel(cfg: PropulsionConfig): HullModel {
  const cached = models.get(cfg);
  if (cached) return cached;
  const { boat } = cfg;
  const vS = boat.maxSpeedSurfacedKn * MPS_PER_KNOT;
  const vU = boat.maxSpeedSubmergedKn * MPS_PER_KNOT;
  const thrustSurfaced = (boat.powerSurfacedHp * WATTS_PER_HP * cfg.propulsiveEfficiency) / vS;
  const thrustSubmerged = (boat.powerSubmergedHp * WATTS_PER_HP * cfg.propulsiveEfficiency) / vU;
  const kt = thrustSurfaced / (cfg.dieselMaxRpm * cfg.dieselMaxRpm);
  const k1 = cfg.linearDragNPerMps;
  const model: HullModel = {
    kt,
    // Same screws: the motors' power sets the revolutions they can reach.
    electricMaxRpm: Math.sqrt(thrustSubmerged / kt),
    maxThrustN: thrustSurfaced,
    k2Surfaced: Math.max(1, (thrustSurfaced - k1 * vS) / (vS * vS)),
    k2Submerged: Math.max(1, (thrustSubmerged - k1 * vU) / (vU * vU)),
    massSurfacedKg: boat.displacementSurfacedT * 1000,
    massSubmergedKg: boat.displacementSubmergedT * 1000,
  };
  models.set(cfg, model);
  return model;
}

export function driveConfig(mode: PropulsionMode, cfg: PropulsionConfig): DriveConfig {
  return mode === 'diesel' ? cfg.diesel : cfg.electric;
}

/** Shaft rpm at full power of the drive. */
export function maxRpm(mode: PropulsionMode, cfg: PropulsionConfig): number {
  return mode === 'diesel' ? cfg.dieselMaxRpm : hullModel(cfg).electricMaxRpm;
}

/** Steady speed an order is set up for in a propulsion mode, m/s. */
export function orderSpeedMps(
  order: EngineOrderId,
  mode: PropulsionMode,
  cfg: PropulsionConfig,
): number {
  return driveConfig(mode, cfg).orderSpeedKn[order] * MPS_PER_KNOT;
}

/** Combined thrust of both screws, N (positive ahead). */
export function thrustN(rpm: number, cfg: PropulsionConfig): number {
  const t = hullModel(cfg).kt * rpm * Math.abs(rpm);
  return rpm < 0 ? t * cfg.asternThrustFactor : t;
}

/** Straight-running hull resistance, N (same sign as `speedMps`). `submergence` in [0, 1]. */
export function hullResistanceN(
  speedMps: number,
  submergence: number,
  cfg: PropulsionConfig,
): number {
  const m = hullModel(cfg);
  const k2 = m.k2Surfaced + (m.k2Submerged - m.k2Surfaced) * submergence;
  const quadratic = k2 * speedMps * Math.abs(speedMps);
  return (
    cfg.linearDragNPerMps * speedMps + (speedMps < 0 ? quadratic * cfg.asternDragFactor : quadratic)
  );
}

/** Displacement plus added mass, kg, blended from surfaced to submerged. */
export function effectiveMassKg(submergence: number, cfg: PropulsionConfig): number {
  const m = hullModel(cfg);
  const mass = m.massSurfacedKg + (m.massSubmergedKg - m.massSurfacedKg) * submergence;
  return mass * (1 + cfg.addedMassFraction);
}

/** Shaft revolutions whose thrust balances the hull at `speedMps` (signed). */
export function rpmForSteadySpeed(
  speedMps: number,
  submergence: number,
  cfg: PropulsionConfig,
): number {
  const resistance = hullResistanceN(speedMps, submergence, cfg);
  const kt = hullModel(cfg).kt;
  return resistance >= 0
    ? Math.sqrt(resistance / kt)
    : -Math.sqrt(-resistance / (kt * cfg.asternThrustFactor));
}

/** Speed the current order is expected to settle at in `mode`, m/s. */
export function estimatedTargetSpeedMps(
  engineOrder: EngineOrderId | null,
  orderedSpeedMps: number,
  mode: PropulsionMode,
  maxAheadMps: number,
  maxAsternMps: number,
  cfg: PropulsionConfig,
): number {
  if (engineOrder !== null) return orderSpeedMps(engineOrder, mode, cfg);
  return clamp(orderedSpeedMps, -maxAsternMps, maxAheadMps);
}

/** Effective shaft power as a fraction of the drive's full power (∝ rpm³). */
export function shaftPowerFraction(
  rpm: number,
  mode: PropulsionMode,
  cfg: PropulsionConfig,
): number {
  const f = Math.min(1, Math.abs(rpm) / maxRpm(mode, cfg));
  return f * f * f;
}

/** Propulsion state cruising steadily at `speedMps` toward a speed order. */
export function createPropulsionState(
  speedMps: number,
  orderedSpeedMps: number,
  mode: PropulsionMode,
  submergence: number,
  cfg: PropulsionConfig,
): PropulsionState {
  const limit = maxRpm(mode, cfg);
  const rpm = clamp(rpmForSteadySpeed(speedMps, submergence, cfg), -limit, limit);
  const thrust = thrustN(rpm, cfg);
  return {
    engineOrder: null,
    orderedSpeedMps,
    mode,
    targetRpm: clamp(rpmForSteadySpeed(orderedSpeedMps, submergence, cfg), -limit, limit),
    rpm,
    reversalHoldS: 0,
    thrustN: thrust,
    resistanceN: thrust,
    accelerationMps2: 0,
  };
}

export interface SurgeInput {
  readonly speedMps: number;
  /** Speed the order is expected to settle at in `mode` (see `estimatedTargetSpeedMps`). */
  readonly targetSpeedMps: number;
  readonly mode: PropulsionMode;
  /** 0 surfaced at trim … 1 fully submerged (blends mass and resistance). */
  readonly submergence: number;
  readonly yawRateRadPerS: number;
  /** Hull imploded: the shafts stop and the wreck loses way. */
  readonly imploded: boolean;
  /** Optional engine operational power scale in [0, 1] (degraded by combat damage; 0 when inoperative, default 1). */
  readonly powerScale?: number;
  readonly dtS: number;
}

export interface SurgeResult {
  readonly propulsion: PropulsionState;
  readonly speedMps: number;
}

function stepRpm(
  rpm: number,
  targetRpm: number,
  holdS: number,
  drive: DriveConfig,
  cfg: PropulsionConfig,
  dtS: number,
): { rpm: number; holdS: number } {
  if (holdS > 0) return { rpm: 0, holdS: Math.max(0, holdS - dtS) };
  if (rpm !== 0 && targetRpm !== 0 && Math.sign(targetRpm) !== Math.sign(rpm)) {
    // Reversing: run the shafts down, then rest before they turn the other way.
    const next = moveToward(rpm, 0, drive.spinDownRpmPerS * dtS);
    return { rpm: next, holdS: next === 0 ? cfg.reversalDwellS : 0 };
  }
  const rate = Math.abs(targetRpm) > Math.abs(rpm) ? drive.spinUpRpmPerS : drive.spinDownRpmPerS;
  return { rpm: moveToward(rpm, targetRpm, rate * dtS), holdS: 0 };
}

/** Advances shafts and surge by one fixed step. Pure. */
export function stepPropulsion(
  prev: PropulsionState,
  input: SurgeInput,
  cfg: PropulsionConfig,
): SurgeResult {
  const { speedMps: u, submergence, mode, dtS } = input;
  const drive = driveConfig(mode, cfg);
  const powerScale = clamp(input.powerScale ?? 1, 0, 1);
  // Effective shaft RPM limit scales with cube root of available engine power (P ~ rpm^3).
  const rpmPowerScale = powerScale <= 0 ? 0 : powerScale >= 0.999 ? 1 : Math.cbrt(powerScale);
  const limit = maxRpm(mode, cfg) * rpmPowerScale;
  const targetRpm = input.imploded
    ? 0
    : clamp(rpmForSteadySpeed(input.targetSpeedMps, submergence, cfg), -limit, limit);
  const shafts = input.imploded
    ? { rpm: moveToward(prev.rpm, 0, drive.spinDownRpmPerS * 4 * dtS), holdS: 0 }
    : stepRpm(prev.rpm, targetRpm, prev.reversalHoldS, drive, cfg, dtS);

  const mass = effectiveMassKg(submergence, cfg);
  const thrust = thrustN(shafts.rpm, cfg);
  const resistance =
    hullResistanceN(u, submergence, cfg) +
    cfg.turnDragFactor * mass * Math.abs(input.yawRateRadPerS) * u;
  const acceleration = (thrust - resistance) / mass;
  let next = u + acceleration * dtS;
  if (input.imploded) next = moveToward(next, 0, cfg.implodedBrakeMps2 * dtS);
  // With the shafts stopped, resistance alone never reverses the boat and it comes to rest.
  if (shafts.rpm === 0 && (Math.abs(next) < cfg.restSpeedMps || next * u < 0)) next = 0;

  return {
    propulsion: {
      engineOrder: prev.engineOrder,
      orderedSpeedMps: prev.orderedSpeedMps,
      mode,
      targetRpm,
      rpm: shafts.rpm,
      reversalHoldS: shafts.holdS,
      thrustN: thrust,
      resistanceN: resistance,
      accelerationMps2: (next - u) / dtS,
    },
    speedMps: next,
  };
}
