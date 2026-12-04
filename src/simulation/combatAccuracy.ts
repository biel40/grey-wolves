import { DEFAULT_NAVAL_COMBAT_ACCURACY_CONFIG, type NavalCombatAccuracyConfig } from './config.ts';
import { DEG_TO_RAD, clamp } from './math.ts';
import {
  getLightingVisibilityProfile,
  getWeatherProfile,
  type WeatherConditionId,
} from './navalAiConfig.ts';
import { structureMetricsOf } from './shipStructure.ts';
import type { NavalShipState, SubmarineState, Vec2 } from './types.ts';
import type { PerceptionDifficultyId, VesselPerceptionConfig } from './vesselPerception.ts';
import { DEFAULT_WAVE_COMPONENTS, type WaveComponent } from './waves.ts';

/**
 * Progressive target acquisition & dynamic destroyer gunnery accuracy model (pure TypeScript).
 *
 * Models Silent Hunter III/IV inspired fire-control convergence without guaranteed hits or
 * artificial homing:
 * - First salvos open with wide bracketing dispersion (`INITIAL_CONTACT`).
 * - Sustained visual contact and observed fall of shot progress through
 *   `INITIAL_CONTACT` -> `BRACKETING` -> `TRACKING` -> `LOCKED`, refining range, bearing
 *   and estimated target velocity lead within balanced ceilings.
 * - Losing visual contact or aggressive submarine manoeuvring degrades acquisition progressively.
 * - Dispersion (vertical & lateral 1-sigma at the target plane) and analytical hit probability
 *   depend explicitly on distance, acquisition, visibility, sea state, target motion, destroyer
 *   operational condition, surface exposure time and difficulty.
 */

export const TARGET_ACQUISITION_STAGES = [
  'NONE',
  'INITIAL_CONTACT',
  'BRACKETING',
  'TRACKING',
  'LOCKED',
] as const;

export type TargetAcquisitionStage = (typeof TARGET_ACQUISITION_STAGES)[number];

/** Persistent per-battery fire-control acquisition & velocity tracking state. */
export interface TargetAcquisitionState {
  readonly stage: TargetAcquisitionStage;
  /** Continuous acquisition quality in [0, 1]. */
  readonly progress: number;
  /** Seconds the current target has remained continuously exposed under visual lock. */
  readonly exposureTimeS: number;
  /** Seconds since the last active visual update on the target. */
  readonly timeSinceContactS: number;
  readonly lastTargetId: string | null;
  /** Smoothed fire-control estimate of target world velocity (m/s) for ballistic lead. */
  readonly trackedVelocityMps: Vec2;
  /** Last aim observation used for retarget jump detection, m. */
  readonly lastAimM: Vec2 | null;
}

export const EMPTY_TARGET_ACQUISITION: TargetAcquisitionState = Object.freeze({
  stage: 'NONE',
  progress: 0,
  exposureTimeS: 0,
  timeSinceContactS: 0,
  lastTargetId: null,
  trackedVelocityMps: Object.freeze({ x: 0, z: 0 }),
  lastAimM: null,
});

/** Per-factor diagnostic breakdown exposed to tests and the `?aidebug` combat overlay. */
export interface AccuracyFactorBreakdown {
  readonly rangeM: number;
  readonly distanceFactor: number;
  readonly acquisitionFactor: number;
  readonly visibilityFactor: number;
  readonly seaStateFactor: number;
  readonly targetMotionFactor: number;
  readonly attackerConditionFactor: number;
  readonly exposureFactor: number;
  readonly difficultyFactor: number;
  /** Normalized combined precision quality in [0, 1] (higher = tighter dispersion). */
  readonly overallPrecision: number;
}

/** Dynamic fire-control solution output used to disperse 3D ballistic shots and drive telemetry. */
export interface DynamicAccuracySolution {
  /** Analytical estimated hit probability in [floor, cap] against current target silhouette. */
  readonly hitProbability: number;
  /** 1-sigma vertical error at the target plane, m (maps to barrel elevation dispersion). */
  readonly sigmaVerticalM: number;
  /** 1-sigma cross-range (lateral) error at the target plane, m (maps to azimuth dispersion). */
  readonly sigmaLateralM: number;
  /** Effective horizontal range spread at the water plane for 3D debug ellipse display, m. */
  readonly sigmaRangeApproxM: number;
  /** Fire-control velocity lead fidelity in [0, 1]. */
  readonly leadQuality: number;
  /** Rangefinder optical aim-bias reduction in [0, 1] (converges aim onto true optical center). */
  readonly aimConvergence: number;
  readonly factors: AccuracyFactorBreakdown;
}

/** Cumulative per-battery gunnery telemetry for diagnostics, balancing & acceptance tests. */
export interface BatteryCombatStats {
  readonly shotsFired: number;
  readonly directHits: number;
  readonly waterImpacts: number;
  readonly shipHits: number;
  readonly totalDamageDealt: number;
}

export const ZERO_BATTERY_COMBAT_STATS: BatteryCombatStats = Object.freeze({
  shotsFired: 0,
  directHits: 0,
  waterImpacts: 0,
  shipHits: 0,
  totalDamageDealt: 0,
});

export interface AcquisitionStepInput {
  readonly previous: TargetAcquisitionState;
  readonly hasVisualLock: boolean;
  readonly targetId: string | null;
  readonly aimM: Vec2 | null;
  readonly rangeM: number;
  readonly visualSignal: number;
  readonly ship: NavalShipState;
  readonly submarine: SubmarineState;
  readonly perception?: VesselPerceptionConfig;
  readonly shotsFiredThisTick: number;
  readonly retargetResetM: number;
  readonly dtS: number;
}

export interface AccuracyEvalInput {
  readonly ship: NavalShipState;
  readonly submarine: SubmarineState;
  readonly rangeM: number;
  readonly acquisition: TargetAcquisitionState;
  readonly positionKind: 'known' | 'estimated';
  readonly perception?: VesselPerceptionConfig;
  readonly waves?: readonly WaveComponent[];
}

export function classifyAcquisitionStage(
  progress: number,
  hasVisualLock: boolean,
  cfg: NavalCombatAccuracyConfig = DEFAULT_NAVAL_COMBAT_ACCURACY_CONFIG,
): TargetAcquisitionStage {
  if (!hasVisualLock && progress <= 0.01) return 'NONE';
  if (progress >= cfg.lockedThreshold) return 'LOCKED';
  if (progress >= cfg.trackingThreshold) return 'TRACKING';
  if (progress >= cfg.bracketingThreshold) return 'BRACKETING';
  return hasVisualLock || progress > 0.01 ? 'INITIAL_CONTACT' : 'NONE';
}

/** Evaluates destroyer operational fire-control condition in [0.25, 1] (1 = pristine). */
export function evaluateAttackerCondition(ship: NavalShipState): number {
  const integrity = clamp(ship.integrity ?? 1, 0, 1);
  const listDeg = Math.abs(ship.damageListDeg ?? 0);
  const listPenalty = clamp(listDeg / 18, 0, 1) * 0.28;
  const firePenalty = clamp(ship.artilleryDamage?.fireIntensity ?? 0, 0, 1) * 0.22;
  let commandPenalty = 0;
  let structurePenalty = 0;
  if (ship.structure) {
    const metrics = structureMetricsOf(ship);
    if (metrics) {
      structurePenalty = (1 - clamp(metrics.hullIntegrity, 0, 1)) * 0.25;
      for (let i = 0; i < ship.structure.sections.length; i++) {
        const sec = ship.structure.sections[i];
        if (!sec) continue;
        if (sec.flooding > 0.25) structurePenalty += sec.flooding * 0.06;
      }
      if (metrics.withdrawing) commandPenalty += 0.18;
    }
  }
  const integrityPenalty = (1 - integrity) * 0.55;
  return clamp(
    1 - integrityPenalty - listPenalty - firePenalty - structurePenalty - commandPenalty,
    0.25,
    1,
  );
}

/** Evaluates normalized optical visibility in [minVisibilityFactor, 1] from lighting & weather. */
export function evaluateGunneryVisibility(
  perception: VesselPerceptionConfig | undefined,
  cfg: NavalCombatAccuracyConfig = DEFAULT_NAVAL_COMBAT_ACCURACY_CONFIG,
): number {
  if (!perception) return 0.96;
  const lightingProfile = perception.lightingPreset
    ? getLightingVisibilityProfile(perception.lightingPreset)
    : null;
  const weatherId: WeatherConditionId =
    perception.weather ?? lightingProfile?.defaultWeather ?? 'overcast';
  const weather = getWeatherProfile(weatherId);
  // Overcast daylight barely hinders close-range optical rangefinding; night, fog and squalls do.
  const baseVis = clamp(0.28 + 0.72 * clamp(perception.visibilityFactor, 0.25, 1.05), 0.35, 1);
  const weatherScale =
    perception.weather !== undefined
      ? clamp(0.22 + 0.78 * weather.visibilityMultiplier, 0.45, 1)
      : 1;
  return clamp(baseVis * weatherScale, cfg.minVisibilityFactor, 1);
}

/** Evaluates sea-state gunnery steadiness factor in [1 - maxSeaStatePenalty, 1] (1 = glassy calm). */
export function evaluateSeaStateFactor(
  perception: VesselPerceptionConfig | undefined,
  ship: NavalShipState,
  waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
  cfg: NavalCombatAccuracyConfig = DEFAULT_NAVAL_COMBAT_ACCURACY_CONFIG,
): number {
  let waveEnergy = 0;
  for (let i = 0; i < waves.length; i++) {
    const w = waves[i];
    if (w) waveEnergy += w.amplitudeM;
  }
  // Baseline North Atlantic Beaufort 3-4 spectrum has sum(amplitudeM) ~ 0.84 m.
  const waveNorm = clamp((waveEnergy - 0.35) / 1.4, 0, 1);
  const weatherId = perception?.weather;
  const weatherRough =
    weatherId === 'squall'
      ? 0.65
      : weatherId === 'fog'
        ? 0.12
        : weatherId === 'overcast'
          ? 0.15
          : 0;
  const turnHeelNorm = clamp(Math.abs(ship.turnHeelDeg ?? 0) / 8, 0, 1) * 0.25;
  const roughness = clamp(waveNorm * 0.45 + weatherRough + turnHeelNorm, 0, 1);
  return clamp(1 - roughness * cfg.maxSeaStatePenalty, 1 - cfg.maxSeaStatePenalty, 1);
}

/** Computes submarine evasive motion intensity in [0, 1] from yaw rate, acceleration & diving. */
export function evaluateSubmarineManeuverIntensity(submarine: SubmarineState): number {
  const yawRate = Math.abs(submarine.steering?.yawRateDegPerS ?? 0);
  const yawNorm = clamp(yawRate / 2.2, 0, 1);
  const accel = Math.abs(submarine.propulsion?.accelerationMps2 ?? 0);
  const accelNorm = clamp(accel / 0.18, 0, 1);
  const divingNorm =
    submarine.dive.phase === 'crashDiving'
      ? 1
      : submarine.dive.phase === 'diving' || submarine.dive.phase === 'preparingDive'
        ? 0.65
        : clamp((submarine.depthM - 4.74) / 1.8, 0, 1);
  return clamp(yawNorm * 0.72 + accelNorm * 0.25 + divingNorm * 0.45, 0, 1);
}

/**
 * Advances progressive target acquisition and smoothed velocity tracking for one battery.
 * Pure and deterministic.
 */
export function stepTargetAcquisition(
  input: AcquisitionStepInput,
  cfg: NavalCombatAccuracyConfig = DEFAULT_NAVAL_COMBAT_ACCURACY_CONFIG,
): TargetAcquisitionState {
  const { previous, hasVisualLock, targetId, aimM, rangeM, ship, submarine, perception, dtS } =
    input;
  const diffId: PerceptionDifficultyId = perception?.difficulty ?? 'standard';
  const diffGain = cfg.difficultyGainScale[diffId];

  // Submarine world velocity vector (observed gradually through the fire-control director).
  const subH = submarine.headingDeg * DEG_TO_RAD;
  const sway = submarine.steering?.swayMps ?? 0;
  const trueVx = Math.sin(subH) * submarine.speedMps + Math.cos(subH) * sway;
  const trueVz = Math.cos(subH) * submarine.speedMps - Math.sin(subH) * sway;

  if (!hasVisualLock || !aimM || !targetId) {
    // Fast path when already completely idle (avoids per-tick allocations).
    if (
      previous.progress === 0 &&
      previous.exposureTimeS === 0 &&
      previous.lastTargetId === null &&
      previous.trackedVelocityMps.x === 0 &&
      previous.trackedVelocityMps.z === 0 &&
      previous.stage === 'NONE'
    ) {
      return previous;
    }
    // Lost visual contact: degrade acquisition progressively rather than wiping instantly.
    const nextProgress = Math.max(0, previous.progress - cfg.acquisitionDecayPerS * dtS);
    const nextTimeSince = previous.timeSinceContactS + dtS;
    const nextExposure = Math.max(0, previous.exposureTimeS - dtS * 1.5);
    // Tracked velocity decays gently toward zero when unrefreshed.
    const velDecay = Math.exp(-dtS * 0.22);
    const nextVx =
      Math.abs(previous.trackedVelocityMps.x * velDecay) < 1e-4
        ? 0
        : previous.trackedVelocityMps.x * velDecay;
    const nextVz =
      Math.abs(previous.trackedVelocityMps.z * velDecay) < 1e-4
        ? 0
        : previous.trackedVelocityMps.z * velDecay;
    const stage = classifyAcquisitionStage(nextProgress, false, cfg);
    return Object.freeze({
      stage,
      progress: nextProgress,
      exposureTimeS: nextExposure,
      timeSinceContactS: nextTimeSince,
      lastTargetId: nextProgress > 0.01 ? previous.lastTargetId : null,
      trackedVelocityMps: Object.freeze({ x: nextVx, z: nextVz }),
      lastAimM: nextProgress > 0.01 ? previous.lastAimM : null,
    });
  }

  // Target switch or large datum jump degrades acquisition noticeably (re-bracketing).
  const targetChanged = previous.lastTargetId !== null && previous.lastTargetId !== targetId;
  const jumpedFar =
    previous.lastAimM !== null &&
    Math.hypot(aimM.x - previous.lastAimM.x, aimM.z - previous.lastAimM.z) > input.retargetResetM;

  let progress = targetChanged ? 0.08 : jumpedFar ? previous.progress * 0.45 : previous.progress;
  const exposureTimeS = targetChanged ? 0 : previous.exposureTimeS + dtS;
  let trackedVx = targetChanged ? 0 : previous.trackedVelocityMps.x;
  let trackedVz = targetChanged ? 0 : previous.trackedVelocityMps.z;

  const visFactor = evaluateGunneryVisibility(perception, cfg);
  const condFactor = evaluateAttackerCondition(ship);
  const rangeBoost =
    rangeM <= cfg.closeRangeBoostM
      ? 1.35
      : clamp(1.15 - (rangeM - cfg.closeRangeBoostM) / 2800, 0.45, 1.15);
  const signalFactor = clamp(0.45 + 0.65 * clamp(input.visualSignal, 0, 1), 0.45, 1.1);
  const maneuver = evaluateSubmarineManeuverIntensity(submarine);

  // Smooth fire-control velocity tracking: converges slower when target zigzags or visibility is poor.
  const smoothRate = cfg.velocitySmoothRatePerS * visFactor * condFactor * (0.55 + 0.65 * progress);
  const alpha = 1 - Math.exp(-smoothRate * dtS);
  trackedVx += (trueVx - trackedVx) * alpha;
  trackedVz += (trueVz - trackedVz) * alpha;

  // Gain from continuous visual tracking + observed salvo fall-of-shot spotting.
  const gainPerS =
    cfg.acquisitionGainPerS * diffGain * visFactor * condFactor * rangeBoost * signalFactor;
  const erosionPerS = cfg.maneuverErosionPerS * maneuver;
  const salvoJump =
    input.shotsFiredThisTick > 0
      ? cfg.acquisitionSalvoBonus * input.shotsFiredThisTick * visFactor * condFactor
      : 0;

  progress = clamp(progress + (gainPerS - erosionPerS) * dtS + salvoJump, 0.04, 1);

  // Subtle cap when conditions are severely degraded (heavy damage or dense fog).
  const maxReachable = clamp(0.35 + 0.65 * visFactor * condFactor, 0.35, 1);
  if (progress > maxReachable) {
    progress = Math.max(maxReachable, progress - cfg.acquisitionDecayPerS * 0.5 * dtS);
  }

  return Object.freeze({
    stage: classifyAcquisitionStage(progress, true, cfg),
    progress,
    exposureTimeS,
    timeSinceContactS: 0,
    lastTargetId: targetId,
    trackedVelocityMps: Object.freeze({ x: trackedVx, z: trackedVz }),
    lastAimM: Object.freeze({ x: aimM.x, z: aimM.z }),
  });
}

/**
 * Evaluates the dynamic destroyer gunnery accuracy solution for the current engagement state.
 * Pure, deterministic, allocation-light, and fully driven by `NavalCombatAccuracyConfig`.
 */
export function evaluateDynamicAccuracy(
  input: AccuracyEvalInput,
  cfg: NavalCombatAccuracyConfig = DEFAULT_NAVAL_COMBAT_ACCURACY_CONFIG,
): DynamicAccuracySolution {
  const { ship, submarine, rangeM, acquisition, positionKind, perception, waves } = input;
  const diffId: PerceptionDifficultyId = perception?.difficulty ?? 'standard';
  const r = Math.max(80, rangeM);

  // 1. Distance factor: highest at close range (<= 450 m), tapering smoothly out to 2500+ m.
  const excessRangeM = Math.max(0, r - cfg.closeRangeM);
  const distanceFactor = clamp(1 / (1 + excessRangeM / Math.max(100, cfg.rangeFalloffM)), 0.16, 1);

  // 2. Acquisition factor: improves progressively from INITIAL_CONTACT (0) to LOCKED (1).
  const acqNorm = clamp(acquisition.progress, 0, 1);
  const acquisitionFactor = clamp(0.28 + 0.72 * acqNorm, 0.28, 1);
  const estPenalty = positionKind === 'estimated' ? 0.78 : 1.0;

  // 3. Visibility factor (day/overcast/sunset/night + weather/fog).
  const visibilityFactor = evaluateGunneryVisibility(perception, cfg);

  // 4. Sea state factor (wave energy + weather squall + ship turn heel).
  const seaStateFactor = evaluateSeaStateFactor(perception, ship, waves, cfg);

  // 5. Submarine motion & diving silhouette factor.
  const speedNorm = clamp(Math.abs(submarine.speedMps) / 9.0, 0, 1);
  const maneuverNorm = evaluateSubmarineManeuverIntensity(submarine);
  const divingFrac = clamp((submarine.depthM - 4.74) / 1.8, 0, 1);
  const targetMotionFactor = clamp(
    1 -
      speedNorm * cfg.maxTargetSpeedPenalty -
      maneuverNorm * cfg.maxTargetManeuverPenalty -
      divingFrac * cfg.targetDivingPenalty,
    0.22,
    1,
  );

  // 6. Destroyer operational condition factor (hull integrity, list, fires, structure).
  const rawCond = evaluateAttackerCondition(ship);
  const attackerConditionFactor = clamp(
    1 - (1 - rawCond) * (cfg.maxAttackerDamagePenalty / 0.75),
    1 - cfg.maxAttackerDamagePenalty,
    1,
  );

  // 7. Continuous player surface exposure factor (lingering surfaced makes gunners deadlier).
  const exposureNorm = clamp(acquisition.exposureTimeS / Math.max(1, cfg.exposureFullBonusS), 0, 1);
  const exposureFactor = 1 + exposureNorm * cfg.exposureMaxBonus;

  // 8. Difficulty factor.
  const diffSpread = cfg.difficultySpreadScale[diffId];
  const difficultyFactor = clamp(1 / diffSpread, 0.5, 1.4);

  // Combine into Gaussian 1-sigma dispersion at the target plane (vertical & lateral).
  const rangeKm = r / 1000;
  const baseVert = cfg.baseSigmaVerticalM + rangeKm * cfg.verticalSigmaPerKmM;
  const baseLat = cfg.baseSigmaLateralM + rangeKm * cfg.lateralSigmaPerKmM;

  // Acquisition bracket multiplier: wide on initial salvos, tight at LOCKED.
  const acqSpreadMult =
    cfg.initialContactSpreadMult +
    (cfg.lockedSpreadMult - cfg.initialContactSpreadMult) * Math.pow(acqNorm, 0.85);

  // Environmental, target-motion, damage and exposure penalties multiply the spread cleanly.
  const envAndStatePenalty =
    1 /
    Math.max(
      0.18,
      estPenalty *
        visibilityFactor *
        seaStateFactor *
        targetMotionFactor *
        attackerConditionFactor *
        exposureFactor,
    );

  const totalSpreadMult = acqSpreadMult * envAndStatePenalty * diffSpread;
  const sigmaVerticalM = Math.max(cfg.minSigmaVerticalM, baseVert * totalSpreadMult);
  const sigmaLateralM = Math.max(cfg.minSigmaLateralM, baseLat * totalSpreadMult);

  // Lead quality: improves with acquisition, visibility, destroyer health & difficulty; penalized by sudden manoeuvres.
  const leadQuality = clamp(
    (0.28 + 0.72 * acqNorm) *
      visibilityFactor *
      attackerConditionFactor *
      (1 - maneuverNorm * 0.35) *
      cfg.difficultyLeadScale[diffId],
    0.15,
    0.96,
  );

  // Aim convergence: fire-control rangefinder removes initial sighting datum bias as acquisition builds.
  const aimConvergence = clamp(
    (0.45 + 0.55 * Math.pow(acqNorm, 0.65)) *
      (0.55 + 0.45 * visibilityFactor) *
      (0.45 + 0.55 * attackerConditionFactor),
    0.25,
    0.98,
  );

  // Analytical 2D Gaussian hit probability against the submarine's projected silhouette at current aspect.
  const bearingToSubRad = Math.atan2(
    submarine.positionM.x - ship.positionM.x,
    submarine.positionM.z - ship.positionM.z,
  );
  const relAspectRad = bearingToSubRad - submarine.headingDeg * DEG_TO_RAD;
  const sinA = Math.abs(Math.sin(relAspectRad));
  const cosA = Math.abs(Math.cos(relAspectRad));
  // Effective half-width presented across the line of fire (beam when bow-on, half-length when broadside).
  const presentedHalfWidthM = 3.1 * cosA + 28.0 * sinA;
  // Effective half-height presented above water (hull + tower contribution, shrinking when diving).
  const exposedScale = clamp(1 - divingFrac * 0.6, 0.35, 1);
  const presentedHalfHeightM = 1.45 * exposedScale;

  const pLat = erfApprox(presentedHalfWidthM / (Math.SQRT2 * sigmaLateralM));
  const pVert = erfApprox(presentedHalfHeightM / (Math.SQRT2 * sigmaVerticalM));
  const rawHitProb = pLat * pVert;
  const hitProbability = clamp(rawHitProb, cfg.minHitProbabilityFloor, cfg.maxHitProbabilityCap);

  // Approximate water-plane range spread for debug ring/ellipse display.
  const approxDescentTan = Math.max(0.055, (r * 9.81) / (520 * 520));
  const sigmaRangeApproxM = clamp(sigmaVerticalM / approxDescentTan, 4, 140);

  const overallPrecision = clamp(
    distanceFactor *
      acquisitionFactor *
      visibilityFactor *
      seaStateFactor *
      targetMotionFactor *
      attackerConditionFactor *
      clamp(exposureFactor / (1 + cfg.exposureMaxBonus), 0.7, 1),
    0,
    1,
  );

  return Object.freeze({
    hitProbability,
    sigmaVerticalM,
    sigmaLateralM,
    sigmaRangeApproxM,
    leadQuality,
    aimConvergence,
    factors: Object.freeze({
      rangeM: r,
      distanceFactor,
      acquisitionFactor,
      visibilityFactor,
      seaStateFactor,
      targetMotionFactor,
      attackerConditionFactor,
      exposureFactor,
      difficultyFactor,
      overallPrecision,
    }),
  });
}

/** Abramowitz & Stegun 7.1.26 erf(x) approximation (max error < 1.5e-7, allocation-free). */
function erfApprox(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax);
  return sign * y;
}
