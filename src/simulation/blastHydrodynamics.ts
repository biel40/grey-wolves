import { DEG_TO_RAD, clamp } from './math.ts';
import { DEFAULT_DEPTH_CHARGE_CONFIG, type SubmarineBlastResponseConfig } from './navalAiConfig.ts';

/**
 * Pure, deterministic hydrodynamic blast-response model for a heavy Type VII-C submarine.
 *
 * Separates transient underwater explosion impulses cleanly from player helm orders,
 * propulsion, and diving planes, integrating a 5-stage physical recovery sequence:
 *   1. `impact`      — initial directional momentum & structural shock transfer
 *   2. `displaced`   — 3D translational displacement (surge/sway/heave), yaw drift & stability upset
 *   3. `oscillating` — underdamped heavy-mass roll, pitch and vertical buoyant oscillations
 *   4. `recovering`  — progressive equilibrium settlement and restoration of autopilot authority
 *   5. `idle`        — settled back into normal navigation without any teleportation return
 *
 * Consecutive blasts combine with soft asymptotic saturation so rapid depth-charge sticks
 * feel oppressive and heavy without unbounded momentum, wild spinning, or numerical instability.
 * Fixed internal sub-stepping guarantees FPS-independent trajectories.
 */

export const BLAST_RECOVERY_PHASES = [
  'idle',
  'impact',
  'displaced',
  'oscillating',
  'recovering',
] as const;

export type BlastRecoveryPhase = (typeof BLAST_RECOVERY_PHASES)[number];

/** Directional underwater blast impulse expressed in submarine-local coordinates (+X stbd, +Y up, +Z bow). */
export interface HydrodynamicBlastImpulse {
  readonly physicalImpulse: number;
  readonly localX: number;
  readonly localY: number;
  readonly localZ: number;
}

/** Normalized local push direction vector (away from the detonation origin). */
export interface LocalBlastDirection {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Authoritative transient hydrodynamic blast state attached to `SubmarineState`. */
export interface SubmarineBlastDynamicsState {
  readonly phase: BlastRecoveryPhase;
  /** Transient longitudinal surge velocity in submarine-local frame (+Z bow), m/s. */
  readonly surgeVelMps: number;
  /** Transient lateral sway velocity in submarine-local frame (+X starboard), m/s. */
  readonly swayVelMps: number;
  /** Transient vertical heave drift velocity (+ = deeper / increasing depthM), m/s. */
  readonly heaveDriftVelMps: number;
  /** Underdamped vertical buoyant oscillation offset (+ = deeper), m. */
  readonly heaveOscM: number;
  readonly heaveOscVelMps: number;
  /** Underdamped transient roll excursion (+ = starboard down), deg & deg/s. */
  readonly rollDeg: number;
  readonly rollRateDegPerS: number;
  /** Underdamped transient pitch excursion (+ = bow down), deg & deg/s. */
  readonly pitchDeg: number;
  readonly pitchRateDegPerS: number;
  /** Transient hydrodynamic yaw angular velocity (+ = clockwise / starboard), deg/s. */
  readonly yawRateDegPerS: number;
  /** Decaying structural hull vibration level in [0, 1] (feeds cameras, periscope & instruments). */
  readonly structuralVibration: number;
  /** Temporary heading autopilot suppression in [0, 1] (prevents instant cancellation of yaw drift). */
  readonly headingSuppression: number;
  /** Temporary depth-keeping planesman suppression in [0, 1] (prevents instant cancellation of heave). */
  readonly depthSuppression: number;
  /** Cumulative 3D displacement accumulated during the current disturbance episode, m. */
  readonly episodeDisplacementM: number;
  /** Cumulative heading excursion integrated during the current disturbance episode, deg. */
  readonly episodeYawDeltaDeg: number;
  /** Peak absolute roll angle recorded during the current disturbance episode, deg. */
  readonly peakRollDeg: number;
  /** Peak absolute pitch angle recorded during the current disturbance episode, deg. */
  readonly peakPitchDeg: number;
  /** Normalized intensity [0, 1] of the most recent physical blast impulse. */
  readonly lastImpulseIntensity: number;
  /** Unit push direction (away from detonation) in submarine-local coordinates. */
  readonly lastPushLocal: LocalBlastDirection;
  /** Elapsed simulated time since the last physical blast impulse, s (`Infinity` when idle). */
  readonly timeSinceLastBlastS: number;
  /** Total physical blast impulses absorbed by the submarine during this patrol. */
  readonly totalBlastCount: number;
}

export const ZERO_LOCAL_DIR: LocalBlastDirection = Object.freeze({ x: 0, y: 0, z: 0 });

export const IDLE_SUBMARINE_BLAST_DYNAMICS: SubmarineBlastDynamicsState = Object.freeze({
  phase: 'idle',
  surgeVelMps: 0,
  swayVelMps: 0,
  heaveDriftVelMps: 0,
  heaveOscM: 0,
  heaveOscVelMps: 0,
  rollDeg: 0,
  rollRateDegPerS: 0,
  pitchDeg: 0,
  pitchRateDegPerS: 0,
  yawRateDegPerS: 0,
  structuralVibration: 0,
  headingSuppression: 0,
  depthSuppression: 0,
  episodeDisplacementM: 0,
  episodeYawDeltaDeg: 0,
  peakRollDeg: 0,
  peakPitchDeg: 0,
  lastImpulseIntensity: 0,
  lastPushLocal: ZERO_LOCAL_DIR,
  timeSinceLastBlastS: Number.POSITIVE_INFINITY,
  totalBlastCount: 0,
});

export interface BlastImpulseContext {
  /** Current flooding fraction in [0, 1] (higher flooding slightly reduces stability resistance). */
  readonly flooding?: number;
  /** Current hull integrity in [0, 1]. */
  readonly hullIntegrity?: number;
}

export interface ApplyBlastImpulsesResult {
  readonly state: SubmarineBlastDynamicsState;
  /** Restrained coupled roll-rate transfer for `DiveDynamics` compatibility, deg/s. */
  readonly coupledDiveRollRateDegPerS: number;
  /** Restrained coupled pitch-rate transfer for `DiveDynamics` compatibility, deg/s. */
  readonly coupledDivePitchRateDegPerS: number;
  /** Restrained coupled lateral sway transfer for `SteeringState` compatibility, m/s. */
  readonly coupledSwayMps: number;
}

export interface StepBlastHydrodynamicsInput {
  readonly state: SubmarineBlastDynamicsState | undefined;
  readonly headingDeg: number;
  readonly dtS: number;
  /** Flooding fraction [0, 1] (degrades damping recovery when heavily flooded). */
  readonly flooding?: number;
  /** Pressure-hull integrity [0, 1]. */
  readonly hullIntegrity?: number;
  /** True when the pressure hull has imploded (disables elastic righting recovery). */
  readonly imploded?: boolean;
}

export interface StepBlastHydrodynamicsResult {
  readonly state: SubmarineBlastDynamicsState;
  /** World-space horizontal displacement delta for this step (never snapped back), m. */
  readonly worldDeltaX: number;
  readonly worldDeltaZ: number;
  /** Depth displacement delta for this step (+ = deeper, clamped by caller to [0, seabed]), m. */
  readonly depthDeltaM: number;
  /** Smooth heading excursion delta for this step (+ = clockwise / starboard), deg. */
  readonly headingDeltaDeg: number;
  /** Multiplier in [0.1, 1] applied to automatic course-keeping rudder authority. */
  readonly headingAutopilotScale: number;
  /** Multiplier in [0.1, 1] applied to automatic depth-keeping planesman authority. */
  readonly depthHoldScale: number;
}

const DEFAULT_CFG: SubmarineBlastResponseConfig = DEFAULT_DEPTH_CHARGE_CONFIG.blastResponse!;

function softAdd(current: number, delta: number, limit: number): number {
  if (limit <= 0 || !Number.isFinite(delta) || delta === 0) return clamp(current, -limit, limit);
  const sameDir = current * delta > 0;
  // Asymptotic headroom slows additional kicks in the same direction so consecutive blasts
  // never stack linearly into absurd speeds or violent flips, while opposing blasts check motion.
  const headroom = sameDir ? clamp(1 - Math.abs(current) / limit, 0.08, 1) : 1;
  return clamp(current + delta * headroom, -limit, limit);
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

/** Sanitizes an optional blast-dynamics snapshot into finite, bounded values. */
export function sanitizeBlastDynamics(
  state: SubmarineBlastDynamicsState | undefined,
  cfg: SubmarineBlastResponseConfig = DEFAULT_CFG,
): SubmarineBlastDynamicsState {
  if (!state || state.phase === 'idle') return IDLE_SUBMARINE_BLAST_DYNAMICS;
  return Object.freeze({
    phase: state.phase,
    surgeVelMps: clamp(finiteOr(state.surgeVelMps, 0), -cfg.maxTotalSurgeMps, cfg.maxTotalSurgeMps),
    swayVelMps: clamp(finiteOr(state.swayVelMps, 0), -cfg.maxTotalSwayMps, cfg.maxTotalSwayMps),
    heaveDriftVelMps: clamp(
      finiteOr(state.heaveDriftVelMps, 0),
      -cfg.maxTotalVerticalMps,
      cfg.maxTotalVerticalMps,
    ),
    heaveOscM: clamp(finiteOr(state.heaveOscM, 0), -cfg.maxHeaveOscM, cfg.maxHeaveOscM),
    heaveOscVelMps: clamp(
      finiteOr(state.heaveOscVelMps, 0),
      -cfg.maxTotalVerticalMps,
      cfg.maxTotalVerticalMps,
    ),
    rollDeg: clamp(finiteOr(state.rollDeg, 0), -cfg.maxRollDeg, cfg.maxRollDeg),
    rollRateDegPerS: clamp(
      finiteOr(state.rollRateDegPerS, 0),
      -cfg.maxRollRateDegPerS,
      cfg.maxRollRateDegPerS,
    ),
    pitchDeg: clamp(finiteOr(state.pitchDeg, 0), -cfg.maxPitchDeg, cfg.maxPitchDeg),
    pitchRateDegPerS: clamp(
      finiteOr(state.pitchRateDegPerS, 0),
      -cfg.maxPitchRateDegPerS,
      cfg.maxPitchRateDegPerS,
    ),
    yawRateDegPerS: clamp(
      finiteOr(state.yawRateDegPerS, 0),
      -cfg.maxYawRateDegPerS,
      cfg.maxYawRateDegPerS,
    ),
    structuralVibration: clamp(finiteOr(state.structuralVibration, 0), 0, 1),
    headingSuppression: clamp(finiteOr(state.headingSuppression, 0), 0, 0.95),
    depthSuppression: clamp(finiteOr(state.depthSuppression, 0), 0, 0.95),
    episodeDisplacementM: Math.max(0, finiteOr(state.episodeDisplacementM, 0)),
    episodeYawDeltaDeg: finiteOr(state.episodeYawDeltaDeg, 0),
    peakRollDeg: Math.max(0, finiteOr(state.peakRollDeg, 0)),
    peakPitchDeg: Math.max(0, finiteOr(state.peakPitchDeg, 0)),
    lastImpulseIntensity: clamp(finiteOr(state.lastImpulseIntensity, 0), 0, 1),
    lastPushLocal: state.lastPushLocal ?? ZERO_LOCAL_DIR,
    timeSinceLastBlastS: Math.max(0, finiteOr(state.timeSinceLastBlastS, Number.POSITIVE_INFINITY)),
    totalBlastCount: Math.max(0, Math.round(finiteOr(state.totalBlastCount, 0))),
  });
}

/**
 * Applies one or more underwater blast impulses (in submarine-local coordinates) using a
 * directionally coherent heavy-mass model with soft saturation for consecutive detonations.
 */
export function applyBlastImpulses(
  prev: SubmarineBlastDynamicsState | undefined,
  impulses: readonly HydrodynamicBlastImpulse[],
  cfg: SubmarineBlastResponseConfig = DEFAULT_CFG,
  context?: BlastImpulseContext,
): ApplyBlastImpulsesResult {
  const base = sanitizeBlastDynamics(prev, cfg);
  if (impulses.length === 0) {
    return {
      state: base,
      coupledDiveRollRateDegPerS: 0,
      coupledDivePitchRateDegPerS: 0,
      coupledSwayMps: 0,
    };
  }

  const flooding = clamp(context?.flooding ?? 0, 0, 1);
  const hullIntegrity = clamp(context?.hullIntegrity ?? 1, 0, 1);
  // Weakened/flooded hulls have reduced hydrostatic stability stiffness -> slightly larger sway/roll kick.
  const vulnerabilityScale = 1 + flooding * 0.22 + (1 - hullIntegrity) * 0.14;

  const isFreshEpisode = base.phase === 'idle';
  let surgeVel = base.surgeVelMps;
  let swayVel = base.swayVelMps;
  let heaveDriftVel = base.heaveDriftVelMps;
  let heaveOscVel = base.heaveOscVelMps;
  let rollRate = base.rollRateDegPerS;
  let pitchRate = base.pitchRateDegPerS;
  let yawRate = base.yawRateDegPerS;
  let vibration = base.structuralVibration;
  let headingSupp = base.headingSuppression;
  let depthSupp = base.depthSuppression;
  let lastIntensity = base.lastImpulseIntensity;
  let lastPush = base.lastPushLocal;
  let totalCount = base.totalBlastCount;
  let coupledRoll = 0;
  let coupledPitch = 0;
  let coupledSway = 0;
  let appliedAny = false;

  for (let i = 0; i < impulses.length; i++) {
    const imp = impulses[i];
    if (!imp) continue;
    const p = clamp(imp.physicalImpulse, 0, 1);
    if (p <= 0.015) continue;
    appliedAny = true;
    totalCount++;

    // Normalized push direction (away from blast origin toward submarine center).
    const r = Math.hypot(imp.localX, imp.localY, imp.localZ);
    let pushX: number;
    let pushY: number;
    let pushZ: number;
    if (r > 0.25) {
      pushX = -imp.localX / r;
      pushY = -imp.localY / r;
      pushZ = -imp.localZ / r;
    } else {
      // Degenerate zero-distance blast: push gently upward-port with heavy roll shock.
      pushX = -0.35;
      pushY = 0.88;
      pushZ = -0.2;
      const n = Math.hypot(pushX, pushY, pushZ);
      pushX /= n;
      pushY /= n;
      pushZ /= n;
    }

    // Soft kinetic-energy saturation for consecutive overlapping blasts.
    const energy =
      Math.abs(rollRate) / Math.max(1, cfg.maxRollRateDegPerS) +
      Math.abs(pitchRate) / Math.max(1, cfg.maxPitchRateDegPerS) +
      Math.abs(yawRate) / Math.max(1, cfg.maxYawRateDegPerS) +
      Math.hypot(swayVel, surgeVel) / Math.max(0.2, cfg.maxTotalSwayMps) +
      Math.abs(heaveDriftVel) / Math.max(0.2, cfg.maxTotalVerticalMps);
    const sat = 1 / (1 + energy * cfg.consecutiveSaturationScale);
    const eff = p * sat * vulnerabilityScale;

    // Lever arms normalized to the Type VII-C hull envelope (~67 m length, ~6.2 m beam).
    const longArm = clamp(imp.localZ / 26, -1, 1);
    const vertArm = clamp(imp.localY / 10, -1, 1);

    // 1. Directional 3D translational impulse.
    const swayKick = clamp(pushX * eff * cfg.swayGainMps, -cfg.maxSwayKickMps, cfg.maxSwayKickMps);
    const surgeKick = clamp(
      pushZ * eff * cfg.surgeGainMps,
      -cfg.maxSurgeKickMps,
      cfg.maxSurgeKickMps,
    );
    // In sim depth coordinates (+depth = downward), pushY < 0 (blast above) drives +heaveDriftVel.
    const heaveDriftKick = clamp(
      -pushY * eff * cfg.verticalSpeedGainMps,
      -cfg.maxVerticalKickMps,
      cfg.maxVerticalKickMps,
    );
    // Buoyant vertical oscillation receives both vertical blast component and coupled broadside heave.
    const heaveOscKick = clamp(
      (-pushY * 0.82 + Math.abs(pushX) * 0.28) * eff * cfg.heaveOscGainMps,
      -cfg.maxVerticalKickMps,
      cfg.maxVerticalKickMps,
    );

    swayVel = softAdd(swayVel, swayKick, cfg.maxTotalSwayMps);
    surgeVel = softAdd(surgeVel, surgeKick, cfg.maxTotalSurgeMps);
    heaveDriftVel = softAdd(heaveDriftVel, heaveDriftKick, cfg.maxTotalVerticalMps);
    heaveOscVel = softAdd(heaveOscVel, heaveOscKick, cfg.maxTotalVerticalMps);

    // 2. Directional rotational impulses (roll, pitch, yaw).
    // Starboard blast (localX > 0 -> pushX < 0) pushes boat to port & heels port down (rollDeg < 0).
    const rollFactor = pushX * (0.86 + 0.24 * Math.abs(vertArm));
    const rollKick = clamp(
      rollFactor * eff * cfg.rollRateGainDegPerS,
      -cfg.maxRollRateKickDegPerS,
      cfg.maxRollRateKickDegPerS,
    );

    // Bow-below lifts bow (pitch < 0); bow-above presses bow down (pitch > 0); stern reverses sign.
    const pitchLever = longArm * (vertArm * 0.92 - 0.34 * (1 - Math.abs(vertArm)));
    const pitchKick = clamp(
      pitchLever * eff * cfg.pitchRateGainDegPerS,
      -cfg.maxPitchRateKickDegPerS,
      cfg.maxPitchRateKickDegPerS,
    );

    // Rigid-body yaw torque around vertical axis: bow starboard blast pushes bow port (yaw < 0).
    const yawLever = longArm * pushX;
    const yawKick = clamp(
      yawLever * eff * cfg.yawRateGainDegPerS,
      -cfg.maxYawRateKickDegPerS,
      cfg.maxYawRateKickDegPerS,
    );

    rollRate = softAdd(rollRate, rollKick, cfg.maxRollRateDegPerS);
    pitchRate = softAdd(pitchRate, pitchKick, cfg.maxPitchRateDegPerS);
    yawRate = softAdd(yawRate, yawKick, cfg.maxYawRateDegPerS);

    // Modest coupled reflection into legacy dive/steering channels for cohesive secondary feedback.
    coupledRoll += rollKick * 0.42;
    coupledPitch += pitchKick * 0.34;
    coupledSway += swayKick * 0.24;

    // 3. Structural hull vibration & temporary autopilot/planesman suppression.
    vibration = clamp(Math.max(vibration, p * 0.95) + p * 0.22 * sat, 0, 1);
    const targetSupp = clamp(
      p * 1.15 * cfg.autopilotSuppressionPeak,
      0,
      cfg.autopilotSuppressionPeak,
    );
    headingSupp = Math.max(headingSupp, targetSupp);
    depthSupp = Math.max(depthSupp, targetSupp);

    lastIntensity = p;
    lastPush = Object.freeze({ x: pushX, y: pushY, z: pushZ });
  }

  if (!appliedAny) {
    return {
      state: base,
      coupledDiveRollRateDegPerS: 0,
      coupledDivePitchRateDegPerS: 0,
      coupledSwayMps: 0,
    };
  }

  const nextState: SubmarineBlastDynamicsState = Object.freeze({
    phase: 'impact',
    surgeVelMps: surgeVel,
    swayVelMps: swayVel,
    heaveDriftVelMps: heaveDriftVel,
    heaveOscM: base.heaveOscM,
    heaveOscVelMps: heaveOscVel,
    rollDeg: base.rollDeg,
    rollRateDegPerS: rollRate,
    pitchDeg: base.pitchDeg,
    pitchRateDegPerS: pitchRate,
    yawRateDegPerS: yawRate,
    structuralVibration: vibration,
    headingSuppression: headingSupp,
    depthSuppression: depthSupp,
    episodeDisplacementM: isFreshEpisode ? 0 : base.episodeDisplacementM,
    episodeYawDeltaDeg: isFreshEpisode ? 0 : base.episodeYawDeltaDeg,
    peakRollDeg: isFreshEpisode ? Math.abs(base.rollDeg) : base.peakRollDeg,
    peakPitchDeg: isFreshEpisode ? Math.abs(base.pitchDeg) : base.peakPitchDeg,
    lastImpulseIntensity: lastIntensity,
    lastPushLocal: lastPush,
    timeSinceLastBlastS: 0,
    totalBlastCount: totalCount,
  });

  return {
    state: nextState,
    coupledDiveRollRateDegPerS: clamp(coupledRoll, -5.5, 5.5),
    coupledDivePitchRateDegPerS: clamp(coupledPitch, -3.5, 3.5),
    coupledSwayMps: clamp(coupledSway, -0.65, 0.65),
  };
}

/**
 * Classifies the current 5-stage hydrodynamic recovery lifecycle:
 *   `impact` -> `displaced` -> `oscillating` -> `recovering` -> `idle`
 */
export function classifyBlastRecoveryPhase(state: {
  readonly timeSinceLastBlastS: number;
  readonly surgeVelMps: number;
  readonly swayVelMps: number;
  readonly heaveDriftVelMps: number;
  readonly heaveOscM: number;
  readonly heaveOscVelMps: number;
  readonly rollDeg: number;
  readonly rollRateDegPerS: number;
  readonly pitchDeg: number;
  readonly pitchRateDegPerS: number;
  readonly yawRateDegPerS: number;
  readonly structuralVibration: number;
  readonly headingSuppression: number;
  readonly depthSuppression: number;
}): BlastRecoveryPhase {
  const linSpeed = Math.hypot(state.surgeVelMps, state.swayVelMps, state.heaveDriftVelMps);
  const oscEnergy =
    Math.abs(state.rollDeg) * 0.14 +
    Math.abs(state.rollRateDegPerS) * 0.08 +
    Math.abs(state.pitchDeg) * 0.16 +
    Math.abs(state.pitchRateDegPerS) * 0.1 +
    Math.abs(state.heaveOscM) * 0.55 +
    Math.abs(state.heaveOscVelMps) * 0.45;
  const maxSupp = Math.max(state.headingSuppression, state.depthSuppression);

  if (
    linSpeed < 0.008 &&
    oscEnergy < 0.025 &&
    Math.abs(state.yawRateDegPerS) < 0.02 &&
    state.structuralVibration < 0.008 &&
    maxSupp < 0.015
  ) {
    return 'idle';
  }
  if (state.timeSinceLastBlastS < 0.35) {
    return 'impact';
  }
  if (linSpeed >= 0.24 || maxSupp >= 0.45) {
    return 'displaced';
  }
  if (oscEnergy >= 0.22 || Math.abs(state.yawRateDegPerS) >= 0.28) {
    return 'oscillating';
  }
  return 'recovering';
}

/**
 * Advances transient blast displacement, underdamped heavy-mass roll/pitch/heave oscillations,
 * structural vibration and autopilot suppression using FPS-independent internal sub-stepping.
 */
export function stepBlastHydrodynamics(
  input: StepBlastHydrodynamicsInput,
  cfg: SubmarineBlastResponseConfig = DEFAULT_CFG,
): StepBlastHydrodynamicsResult {
  const prev = input.state;
  if (!prev || prev.phase === 'idle' || input.dtS <= 0 || !Number.isFinite(input.dtS)) {
    return {
      state: prev ?? IDLE_SUBMARINE_BLAST_DYNAMICS,
      worldDeltaX: 0,
      worldDeltaZ: 0,
      depthDeltaM: 0,
      headingDeltaDeg: 0,
      headingAutopilotScale: 1,
      depthHoldScale: 1,
    };
  }

  const base = sanitizeBlastDynamics(prev, cfg);
  const flooding = clamp(input.flooding ?? 0, 0, 1);
  const hullIntegrity = clamp(input.hullIntegrity ?? 1, 0, 1);
  // Heavily flooded or compromised boats recover stability slower and oscillate longer.
  const stabilityPenalty = clamp(flooding * 0.65 + (1 - hullIntegrity) * 0.35, 0, 1);
  const dampingScale = clamp(
    1 - stabilityPenalty * (1 - cfg.damagedDampingFloor),
    cfg.damagedDampingFloor,
    1,
  );
  const stiffnessScale = input.imploded ? 0.2 : clamp(1 - stabilityPenalty * 0.22, 0.72, 1);

  const subStepMax = Math.max(1 / 240, cfg.maxSubstepS);
  const steps = Math.max(1, Math.ceil(input.dtS / subStepMax));
  const h = input.dtS / steps;

  let surgeVel = base.surgeVelMps;
  let swayVel = base.swayVelMps;
  let heaveDriftVel = base.heaveDriftVelMps;
  let heaveOscM = base.heaveOscM;
  let heaveOscVel = base.heaveOscVelMps;
  let rollDeg = base.rollDeg;
  let rollRate = base.rollRateDegPerS;
  let pitchDeg = base.pitchDeg;
  let pitchRate = base.pitchRateDegPerS;
  let yawRate = base.yawRateDegPerS;
  let vibration = base.structuralVibration;
  let headingSupp = base.headingSuppression;
  let depthSupp = base.depthSuppression;
  let timeSince = base.timeSinceLastBlastS;

  let worldDeltaX = 0;
  let worldDeltaZ = 0;
  let depthDeltaM = 0;
  let headingDeltaDeg = 0;
  let headingDeg = input.headingDeg;
  let peakRoll = base.peakRollDeg;
  let peakPitch = base.peakPitchDeg;

  const rollOmega = cfg.rollNaturalFreqRadPerS * Math.sqrt(stiffnessScale);
  const rollZeta = cfg.rollDampingRatio * dampingScale;
  const pitchOmega = cfg.pitchNaturalFreqRadPerS * Math.sqrt(stiffnessScale);
  const pitchZeta = cfg.pitchDampingRatio * dampingScale;
  const heaveOmega = cfg.heaveNaturalFreqRadPerS * Math.sqrt(stiffnessScale);
  const heaveZeta = cfg.heaveDampingRatio * dampingScale;

  const surgeDrag = Math.exp(-cfg.surgeDragPerS * h);
  const swayDrag = Math.exp(-cfg.swayDragPerS * h);
  const heaveDrag = Math.exp(-cfg.heaveDragPerS * h);
  const yawDrag = Math.exp(-cfg.yawDragPerS * h);
  const vibDecay = Math.exp(-h / Math.max(0.1, cfg.vibrationDecayS));
  const headSuppDecay = Math.exp(-h / Math.max(0.2, cfg.headingSuppressionDecayS / dampingScale));
  const depthSuppDecay = Math.exp(-h / Math.max(0.2, cfg.depthSuppressionDecayS / dampingScale));

  for (let s = 0; s < steps; s++) {
    timeSince += h;

    // 1. Exponential hydrodynamic drag on translational drift & transient yaw velocity.
    // Using trapezoidal midpoint velocity over each substep keeps total displacement nearly exact.
    const nextSurge = surgeVel * surgeDrag;
    const nextSway = swayVel * swayDrag;
    const nextHeaveDrift = heaveDriftVel * heaveDrag;
    const nextYawRate = yawRate * yawDrag;

    const avgSurge = 0.5 * (surgeVel + nextSurge);
    const avgSway = 0.5 * (swayVel + nextSway);
    const avgHeaveDrift = 0.5 * (heaveDriftVel + nextHeaveDrift);
    const avgYawRate = 0.5 * (yawRate + nextYawRate);

    const stepHeadingDelta = avgYawRate * h;
    headingDeltaDeg += stepHeadingDelta;
    headingDeg += stepHeadingDelta;

    const rad = headingDeg * DEG_TO_RAD;
    const sinH = Math.sin(rad);
    const cosH = Math.cos(rad);
    worldDeltaX += (sinH * avgSurge + cosH * avgSway) * h;
    worldDeltaZ += (cosH * avgSurge - sinH * avgSway) * h;
    depthDeltaM += avgHeaveDrift * h;

    surgeVel = nextSurge;
    swayVel = nextSway;
    heaveDriftVel = nextHeaveDrift;
    yawRate = nextYawRate;

    // 2. Underdamped heavy-mass spring-damper oscillators (roll, pitch, buoyant heave).
    const rollAcc = -rollOmega * rollOmega * rollDeg - 2 * rollZeta * rollOmega * rollRate;
    rollRate = clamp(rollRate + rollAcc * h, -cfg.maxRollRateDegPerS, cfg.maxRollRateDegPerS);
    rollDeg = clamp(rollDeg + rollRate * h, -cfg.maxRollDeg, cfg.maxRollDeg);

    const pitchAcc = -pitchOmega * pitchOmega * pitchDeg - 2 * pitchZeta * pitchOmega * pitchRate;
    pitchRate = clamp(pitchRate + pitchAcc * h, -cfg.maxPitchRateDegPerS, cfg.maxPitchRateDegPerS);
    pitchDeg = clamp(pitchDeg + pitchRate * h, -cfg.maxPitchDeg, cfg.maxPitchDeg);

    const heaveAcc =
      -heaveOmega * heaveOmega * heaveOscM - 2 * heaveZeta * heaveOmega * heaveOscVel;
    heaveOscVel = clamp(
      heaveOscVel + heaveAcc * h,
      -cfg.maxTotalVerticalMps,
      cfg.maxTotalVerticalMps,
    );
    const nextHeaveOscM = clamp(heaveOscM + heaveOscVel * h, -cfg.maxHeaveOscM, cfg.maxHeaveOscM);
    depthDeltaM += nextHeaveOscM - heaveOscM;
    heaveOscM = nextHeaveOscM;

    peakRoll = Math.max(peakRoll, Math.abs(rollDeg));
    peakPitch = Math.max(peakPitch, Math.abs(pitchDeg));

    // 3. Structural vibration & automatic control suppression recovery.
    vibration *= vibDecay;
    headingSupp *= headSuppDecay;
    depthSupp *= depthSuppDecay;
  }

  const stepDispM = Math.hypot(worldDeltaX, worldDeltaZ, depthDeltaM);
  const nextPhase = classifyBlastRecoveryPhase({
    timeSinceLastBlastS: timeSince,
    surgeVelMps: surgeVel,
    swayVelMps: swayVel,
    heaveDriftVelMps: heaveDriftVel,
    heaveOscM,
    heaveOscVelMps: heaveOscVel,
    rollDeg,
    rollRateDegPerS: rollRate,
    pitchDeg,
    pitchRateDegPerS: pitchRate,
    yawRateDegPerS: yawRate,
    structuralVibration: vibration,
    headingSuppression: headingSupp,
    depthSuppression: depthSupp,
  });

  if (nextPhase === 'idle') {
    const settledState: SubmarineBlastDynamicsState = Object.freeze({
      ...IDLE_SUBMARINE_BLAST_DYNAMICS,
      episodeDisplacementM: base.episodeDisplacementM + stepDispM,
      episodeYawDeltaDeg: base.episodeYawDeltaDeg + headingDeltaDeg,
      peakRollDeg: peakRoll,
      peakPitchDeg: peakPitch,
      lastImpulseIntensity: base.lastImpulseIntensity,
      lastPushLocal: base.lastPushLocal,
      timeSinceLastBlastS: timeSince,
      totalBlastCount: base.totalBlastCount,
    });
    return {
      state: settledState,
      worldDeltaX,
      worldDeltaZ,
      depthDeltaM,
      headingDeltaDeg,
      headingAutopilotScale: 1,
      depthHoldScale: 1,
    };
  }

  const nextState: SubmarineBlastDynamicsState = Object.freeze({
    phase: nextPhase,
    surgeVelMps: surgeVel,
    swayVelMps: swayVel,
    heaveDriftVelMps: heaveDriftVel,
    heaveOscM,
    heaveOscVelMps: heaveOscVel,
    rollDeg,
    rollRateDegPerS: rollRate,
    pitchDeg,
    pitchRateDegPerS: pitchRate,
    yawRateDegPerS: yawRate,
    structuralVibration: vibration,
    headingSuppression: headingSupp,
    depthSuppression: depthSupp,
    episodeDisplacementM: base.episodeDisplacementM + stepDispM,
    episodeYawDeltaDeg: base.episodeYawDeltaDeg + headingDeltaDeg,
    peakRollDeg: peakRoll,
    peakPitchDeg: peakPitch,
    lastImpulseIntensity: base.lastImpulseIntensity,
    lastPushLocal: base.lastPushLocal,
    timeSinceLastBlastS: timeSince,
    totalBlastCount: base.totalBlastCount,
  });

  return {
    state: nextState,
    worldDeltaX,
    worldDeltaZ,
    depthDeltaM,
    headingDeltaDeg,
    headingAutopilotScale: clamp(1 - headingSupp, 0.1, 1),
    depthHoldScale: clamp(1 - depthSupp, 0.1, 1),
  };
}
