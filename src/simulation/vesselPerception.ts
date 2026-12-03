import {
  DEG_TO_RAD,
  RAD_TO_DEG,
  clamp,
  normalizeHeadingDeg,
  shortestHeadingDeltaDeg,
} from './math.ts';
import {
  DEFAULT_NAVAL_AI_SCHEDULING,
  DEFAULT_NAVAL_VISUAL_CONFIG,
  getLightingVisibilityProfile,
  type WeatherConditionId,
} from './navalAiConfig.ts';
import type { NavalShipState, SubmarineState, TorpedoState, Vec2 } from './types.ts';
import type { VesselIntelEvent } from './vesselEvents.ts';

/**
 * Abstract, game-balanced enemy perception system (pure TypeScript).
 *
 * Uses fictional gameplay parameters tuned for readable submarine stealth tension,
 * fairness and player agency rather than real-world military sensor performance.
 *
 * Architectural boundary:
 * - Evaluates observable target cues (surface silhouette, periscope mast, propulsion noise,
 *   diving transients, nearby torpedo launches) against environmental visibility.
 * - Produces bounded, uncertain contact estimates (never raw exact player coordinates) and
 *   gradual awareness buildup/decay.
 * - Communicates with enemy vessels exclusively by emitting standard `VesselIntelEvent`s
 *   for the existing FSM (`vesselFsm.ts` / `vesselAi.ts`).
 */

export const AWARENESS_LEVELS = ['UNAWARE', 'SUSPICIOUS', 'ALERTED', 'TRACKING'] as const;
export type AwarenessLevel = (typeof AWARENESS_LEVELS)[number];

export const PERCEPTION_DIFFICULTY_IDS = ['forgiving', 'standard', 'intense'] as const;
export type PerceptionDifficultyId = (typeof PERCEPTION_DIFFICULTY_IDS)[number];

export type PerceptionChannel = 'none' | 'visual' | 'acoustic' | 'combined';

/** Fictional difficulty modifiers scaling detection balance without altering core rules. */
export interface PerceptionDifficultyProfile {
  readonly id: PerceptionDifficultyId;
  readonly label: string;
  /** Multiplier on base fictional visual & acoustic ranges. */
  readonly rangeScale: number;
  /** Multiplier on awareness buildup speed while a cue is present. */
  readonly gainRateScale: number;
  /** Multiplier on awareness decay speed once cues disappear. */
  readonly decayRateScale: number;
  /** Multiplier on positional/bearing uncertainty radius (higher = more forgiving). */
  readonly uncertaintyScale: number;
  /** Awareness level required to emit a tentative alert event to the FSM. */
  readonly alertEmitThreshold: number;
  /** Awareness level required to emit a confirmed encounter/tracking event to the FSM. */
  readonly trackEmitThreshold: number;
}

export const PERCEPTION_DIFFICULTY_PRESETS: Readonly<
  Record<PerceptionDifficultyId, PerceptionDifficultyProfile>
> = Object.freeze({
  forgiving: Object.freeze<PerceptionDifficultyProfile>({
    id: 'forgiving',
    label: 'Forgiving',
    rangeScale: 0.78,
    gainRateScale: 0.72,
    decayRateScale: 1.35,
    uncertaintyScale: 1.35,
    alertEmitThreshold: 0.54,
    trackEmitThreshold: 0.84,
  }),
  standard: Object.freeze<PerceptionDifficultyProfile>({
    id: 'standard',
    label: 'Standard',
    rangeScale: 1.0,
    gainRateScale: 1.0,
    decayRateScale: 1.0,
    uncertaintyScale: 1.0,
    alertEmitThreshold: 0.48,
    trackEmitThreshold: 0.78,
  }),
  intense: Object.freeze<PerceptionDifficultyProfile>({
    id: 'intense',
    label: 'Intense',
    rangeScale: 1.24,
    gainRateScale: 1.32,
    decayRateScale: 0.78,
    uncertaintyScale: 0.76,
    alertEmitThreshold: 0.42,
    trackEmitThreshold: 0.72,
  }),
});

/** Fictional game-balanced sensor parameters (all configurable). */
export interface VesselPerceptionConfig {
  readonly enabled: boolean;
  readonly difficulty: PerceptionDifficultyId;
  /** Environmental visibility multiplier in [0.25, 1.1] (e.g. day=1, overcast=0.82, sunset=0.68, night=0.45). */
  readonly visibilityFactor: number;
  /** Optional active lighting preset id ('day' | 'overcast' | 'sunset' | 'night') for ambient/fog coupling. */
  readonly lightingPreset?: string;
  /** Optional weather condition modifying visual, fog, acoustic and sonar attenuation. */
  readonly weather?: WeatherConditionId;
  /** Optional atmospheric air fog density override (1/m). */
  readonly fogDensityAir?: number;
  /** Staggered sensor evaluation interval per vessel, s (decoupled from fixed physics ticks). */
  readonly evalIntervalS?: number;
  /** Deterministic seed for bounded contact-uncertainty jitter. */
  readonly seed: number;

  /** Base fictional visual detection range for a surfaced hull at full visibility, m. */
  readonly baseVisualRangeM: number;
  /** Base fictional acoustic detection range for a loud fast target, m. */
  readonly baseAcousticRangeM: number;
  /** Fictional range at which a fresh torpedo launch transient can draw attention, m. */
  readonly torpedoAlertRangeM: number;

  /** Base awareness buildup rate per second at strong signal, 1/s. */
  readonly baseGainPerS: number;
  /** Base awareness decay rate per second when cues vanish, 1/s. */
  readonly baseDecayPerS: number;
  /** Minimum signal strength required to build awareness (filters out tiny noise). */
  readonly minSignalFloor: number;
  /** Brief persistence hold after losing signal before awareness starts decaying, s. */
  readonly signalHoldGraceS: number;

  /** Awareness thresholds with hysteresis for discrete `AwarenessLevel` transitions. */
  readonly suspiciousUp: number;
  readonly suspiciousDown: number;
  readonly alertedUp: number;
  readonly alertedDown: number;
  readonly trackingUp: number;
  readonly trackingDown: number;
  /** Awareness below which a previously alerted sensor emits `contactLost`. */
  readonly trackLossThreshold: number;
  /** Awareness below which a previously alerted sensor emits `allClear`. */
  readonly clearThreshold: number;

  /** Contact uncertainty parameters (metres & seconds). */
  readonly minUncertaintyM: number;
  readonly baseUncertaintyM: number;
  readonly rangeUncertaintyRatio: number;
  readonly maxUncertaintyM: number;
  /** Rate at which uncertainty expands once active signal is lost, m/s. */
  readonly uncertaintyGrowthPerS: number;
  /** Cadence at which uncertain contact estimates refresh while cues persist, s. */
  readonly estimateRefreshS: number;
  /** Minimum interval between repeated FSM intel event emissions while cue persists, s. */
  readonly intelEmitIntervalS: number;
}

export const DEFAULT_VESSEL_PERCEPTION_CONFIG: VesselPerceptionConfig = Object.freeze({
  enabled: false,
  difficulty: 'standard',
  visibilityFactor: 0.85,
  evalIntervalS: DEFAULT_NAVAL_AI_SCHEDULING.evalIntervalS,
  seed: 1941,

  baseVisualRangeM: DEFAULT_NAVAL_VISUAL_CONFIG.baseHullRangeM,
  baseAcousticRangeM: 1050,
  torpedoAlertRangeM: 820,

  baseGainPerS: 0.22,
  baseDecayPerS: 0.065,
  minSignalFloor: 0.06,
  signalHoldGraceS: 2.2,

  suspiciousUp: 0.22,
  suspiciousDown: 0.12,
  alertedUp: 0.5,
  alertedDown: 0.36,
  trackingUp: 0.8,
  trackingDown: 0.62,
  trackLossThreshold: 0.4,
  clearThreshold: 0.08,

  minUncertaintyM: 28,
  baseUncertaintyM: 165,
  rangeUncertaintyRatio: 0.14,
  maxUncertaintyM: 420,
  uncertaintyGrowthPerS: 8.5,
  estimateRefreshS: 2.5,
  intelEmitIntervalS: 2.0,
});

/** Lighting preset visibility mapping (fictional gameplay balance). */
export const VISIBILITY_BY_LIGHTING: Readonly<Record<string, number>> = Object.freeze({
  day: 1.0,
  overcast: 0.82,
  sunset: 0.68,
  night: 0.45,
});

/** Per-vessel perception state stored on `NavalShipState.perception` for inspection & debug viz. */
export interface VesselPerceptionState {
  readonly awareness: number;
  readonly level: AwarenessLevel;
  readonly visualSignal: number;
  readonly acousticSignal: number;
  /** Active simulated ASDIC sonar signal in [0, 1] (0 when no sonar return). */
  readonly sonarSignal: number;
  readonly activeChannel: PerceptionChannel;
  readonly certainty: number;
  /** Current effective fictional visual detection envelope radius, m (for debug viz). */
  readonly effectiveVisualRangeM: number;
  /** Current effective fictional acoustic detection envelope radius, m (for debug viz). */
  readonly effectiveAcousticRangeM: number;
  /** Current effective simulated active sonar envelope radius, m (for debug viz). */
  readonly effectiveSonarRangeM: number;
  /** Uncertain contact datum (never raw player position); freezes on signal loss. */
  readonly estimatedDatumM: Vec2 | null;
  readonly estimatedBearingDeg: number | null;
  readonly estimatedRangeM: number | null;
  readonly uncertaintyRadiusM: number;
  /** Remaining persistence grace before awareness begins decaying, s. */
  readonly holdRemainingS: number;
  /** Simulation time of the last intel event emitted to the FSM. */
  readonly lastEmitTimeS: number;
  /** Latched state tracking whether contactLost / allClear has been sent after an alert. */
  readonly alertEmitted: boolean;
  readonly contactLostEmitted: boolean;
  /** Simulation time of the most recent staggered sensor evaluation, s. */
  readonly lastEvalTimeS?: number;
  /** Simulation time of the most recent active ASDIC sonar ping, s. */
  readonly lastSonarPingS?: number;
  /** Diagnostic reason why visual LOS to the submarine was blocked (if any). */
  readonly visualLosBlockedBy?: 'none' | 'submerged' | 'horizon' | 'vessel' | 'obstacle';
}

export const EMPTY_VESSEL_PERCEPTION: VesselPerceptionState = Object.freeze({
  awareness: 0,
  level: 'UNAWARE',
  visualSignal: 0,
  acousticSignal: 0,
  sonarSignal: 0,
  activeChannel: 'none',
  certainty: 0,
  effectiveVisualRangeM: 0,
  effectiveAcousticRangeM: 0,
  effectiveSonarRangeM: 0,
  estimatedDatumM: null,
  estimatedBearingDeg: null,
  estimatedRangeM: null,
  uncertaintyRadiusM: 0,
  holdRemainingS: 0,
  lastEmitTimeS: -Infinity,
  alertEmitted: false,
  contactLostEmitted: false,
});

export interface PerceptionStepResult {
  readonly ships: readonly NavalShipState[];
  readonly eventsByShipId: ReadonlyMap<string, readonly VesselIntelEvent[]>;
}

export function isPerceptionDifficultyId(value: string): value is PerceptionDifficultyId {
  return (PERCEPTION_DIFFICULTY_IDS as readonly string[]).includes(value);
}

export function createPerceptionConfig(
  overrides?: Partial<VesselPerceptionConfig>,
): VesselPerceptionConfig {
  return Object.freeze({
    ...DEFAULT_VESSEL_PERCEPTION_CONFIG,
    ...overrides,
  });
}

export function visibilityForLightingPreset(preset: string): number {
  return VISIBILITY_BY_LIGHTING[preset] ?? getLightingVisibilityProfile(preset).ambientFactor;
}

/** Pure observable target cues derived from submarine physics (zero secret/AI knowledge). */
export interface ObservableTargetCues {
  readonly positionM: Vec2;
  /** Surface/periscope visual exposure in [0, 1]. */
  readonly visualExposure: number;
  /** Propulsion, dive transient & depth-attenuated acoustic signature in [0, 1]. */
  readonly acousticEmission: number;
}

/** Extracts game-balanced visual and acoustic cues from the submarine's physical state. */
export function extractTargetCues(submarine: SubmarineState): ObservableTargetCues {
  const depth = submarine.depthM;
  const speed = Math.abs(submarine.speedMps);
  const phase = submarine.dive.phase;
  const periExt = clamp(submarine.periscopeExtension, 0, 1);

  // 1. Abstract visual exposure: hull surfaced > awash > raised periscope > invisible deep.
  let visualExposure = 0;
  if (phase === 'surfaced' || depth <= 6.2) {
    visualExposure = clamp(0.84 + 0.16 * clamp(speed / 8, 0, 1), 0, 1);
  } else if (depth <= 10.5) {
    const t = clamp(1 - (depth - 6.2) / 4.3, 0, 1);
    visualExposure = 0.28 + 0.54 * t;
  } else if (depth <= 15.0 && periExt > 0.22) {
    // Periscope mast + feather: slow creep with low mast is barely visible; fast feather stands out.
    visualExposure = clamp(0.14 + 0.2 * periExt + 0.18 * clamp(speed / 4.0, 0, 1), 0, 0.52);
  }

  // 2. Abstract acoustic signature: speed noise normalized to surface/submerged propulsion regime
  //    (submerged flank sprint cavitates loudly; slow creep stays whisper-quiet), plus dive transients.
  const refNoiseSpeed = phase === 'surfaced' ? 8.5 : 4.0;
  const speedNoise = 0.78 * Math.pow(clamp(speed / refNoiseSpeed, 0, 1), 1.45);
  let transientNoise = 0;
  if (phase === 'crashDiving' || phase === 'surfacing') transientNoise = 0.34;
  else if (phase === 'diving' || phase === 'preparingDive') transientNoise = 0.18;
  else if (phase === 'ascending') transientNoise = 0.1;

  // Deep-water layer rewards going deep & slow with reduced acoustic reach.
  const depthAtten = depth > 35 ? clamp(1 - ((depth - 35) / 75) * 0.45, 0.52, 1) : 1;
  const acousticEmission = clamp((0.06 + speedNoise + transientNoise) * depthAtten, 0.03, 1);

  return {
    positionM: submarine.positionM,
    visualExposure,
    acousticEmission,
  };
}

/** Deterministic signed unit hash in [-1, 1] for stable, frame-rate independent uncertainty offsets. */
function deterministicUnitOffset(seed: number, salt: number): number {
  let h = (seed ^ Math.imul(salt, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h / 0xffffffff) * 2 - 1;
}

function hashId(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Maps continuous awareness in [0, 1] to discrete `AwarenessLevel` with hysteresis. */
export function resolveAwarenessLevel(
  awareness: number,
  previous: AwarenessLevel,
  config: VesselPerceptionConfig,
): AwarenessLevel {
  if (previous === 'TRACKING') {
    if (awareness >= config.trackingDown) return 'TRACKING';
    if (awareness >= config.alertedDown) return 'ALERTED';
    if (awareness >= config.suspiciousDown) return 'SUSPICIOUS';
    return 'UNAWARE';
  }
  if (previous === 'ALERTED') {
    if (awareness >= config.trackingUp) return 'TRACKING';
    if (awareness >= config.alertedDown) return 'ALERTED';
    if (awareness >= config.suspiciousDown) return 'SUSPICIOUS';
    return 'UNAWARE';
  }
  if (previous === 'SUSPICIOUS') {
    if (awareness >= config.trackingUp) return 'TRACKING';
    if (awareness >= config.alertedUp) return 'ALERTED';
    if (awareness >= config.suspiciousDown) return 'SUSPICIOUS';
    return 'UNAWARE';
  }
  // Previous: UNAWARE
  if (awareness >= config.trackingUp) return 'TRACKING';
  if (awareness >= config.alertedUp) return 'ALERTED';
  if (awareness >= config.suspiciousUp) return 'SUSPICIOUS';
  return 'UNAWARE';
}

/**
 * Evaluates abstract enemy perception for all operational hostile autonomous vessels,
 * updating `ship.perception` and returning `VesselIntelEvent`s to inject into the FSM.
 */
export function stepVesselPerception(
  ships: readonly NavalShipState[],
  submarine: SubmarineState,
  torpedoes: readonly TorpedoState[],
  timeS: number,
  dtS: number,
  config: VesselPerceptionConfig,
): PerceptionStepResult {
  if (!config.enabled || ships.length === 0) {
    return { ships, eventsByShipId: new Map() };
  }

  const diff = PERCEPTION_DIFFICULTY_PRESETS[config.difficulty];
  const visibility = clamp(config.visibilityFactor, 0.25, 1.1);
  const cues = extractTargetCues(submarine);
  const eventsByShipId = new Map<string, VesselIntelEvent[]>();
  let anyShipUpdated = false;
  const nextShips: NavalShipState[] = [];

  for (let i = 0; i < ships.length; i++) {
    const ship = ships[i]!;
    const aiState = ship.ai?.state;
    const operational =
      ship.affiliation === 'hostile' &&
      ship.ai !== undefined &&
      ship.damageState !== 'sunk' &&
      aiState !== 'DISABLED' &&
      aiState !== 'SINKING' &&
      aiState !== 'DESTROYED';

    if (!operational) {
      if (ship.perception && ship.perception.awareness > 0) {
        nextShips.push({ ...ship, perception: EMPTY_VESSEL_PERCEPTION });
        anyShipUpdated = true;
      } else {
        nextShips.push(ship);
      }
      continue;
    }

    const prev = ship.perception ?? EMPTY_VESSEL_PERCEPTION;
    const dx = cues.positionM.x - ship.positionM.x;
    const dz = cues.positionM.z - ship.positionM.z;
    const trueDistM = Math.hypot(dx, dz);
    const trueBearingDeg = normalizeHeadingDeg(Math.atan2(dx, dz) * RAD_TO_DEG);
    const relBearingAbs = Math.abs(shortestHeadingDeltaDeg(ship.headingDeg, trueBearingDeg));
    // Soft directional weighting: stronger forward/abeam lookouts, slightly softer dead astern.
    const arcFactor = 0.78 + 0.22 * Math.cos(relBearingAbs * DEG_TO_RAD * 0.5);

    // 1. Visual channel signal.
    const effectiveVisualRangeM =
      cues.visualExposure > 0
        ? config.baseVisualRangeM *
          diff.rangeScale *
          visibility *
          (0.24 + 0.76 * cues.visualExposure)
        : 0;
    const visualSignal =
      effectiveVisualRangeM > 1 && trueDistM < effectiveVisualRangeM
        ? clamp(
            Math.pow(1 - trueDistM / effectiveVisualRangeM, 1.3) *
              arcFactor *
              (0.35 + 0.65 * cues.visualExposure),
            0,
            1,
          )
        : 0;

    // 2. Acoustic channel signal (escort self-noise reduces listening reach at high speed).
    const escortSelfNoise = 1 - 0.34 * clamp(ship.speedMps / 16, 0, 1);
    const effectiveAcousticRangeM =
      config.baseAcousticRangeM *
      diff.rangeScale *
      escortSelfNoise *
      (0.14 + 0.86 * cues.acousticEmission);
    let acousticSignal =
      effectiveAcousticRangeM > 1 && trueDistM < effectiveAcousticRangeM
        ? clamp(
            Math.pow(1 - trueDistM / effectiveAcousticRangeM, 1.45) *
              (0.3 + 0.7 * cues.acousticEmission),
            0,
            1,
          )
        : 0;

    // 3. Fresh nearby torpedo launch transient (distinct gameplay cue without knowing exact shooter).
    let torpedoAlertCue: { readonly bearingDeg: number; readonly rangeM: number } | null = null;
    const torpedoRangeM = config.torpedoAlertRangeM * diff.rangeScale;
    for (let t = 0; t < torpedoes.length; t++) {
      const torp = torpedoes[t];
      if (!torp || torp.ageS > 2.5) continue;
      const tdx = torp.positionM.x - ship.positionM.x;
      const tdz = torp.positionM.z - ship.positionM.z;
      const tDist = Math.hypot(tdx, tdz);
      if (tDist <= torpedoRangeM) {
        const tSignal = clamp(1 - tDist / torpedoRangeM, 0.25, 0.9);
        if (tSignal > acousticSignal) acousticSignal = tSignal;
        torpedoAlertCue = {
          bearingDeg: normalizeHeadingDeg(Math.atan2(tdx, tdz) * RAD_TO_DEG),
          rangeM: tDist,
        };
        break;
      }
    }

    const activeChannel: PerceptionChannel =
      visualSignal > config.minSignalFloor && acousticSignal > config.minSignalFloor
        ? 'combined'
        : visualSignal > config.minSignalFloor
          ? 'visual'
          : acousticSignal > config.minSignalFloor
            ? 'acoustic'
            : 'none';

    const peakSignal = clamp(
      Math.max(visualSignal, acousticSignal) + 0.18 * Math.min(visualSignal, acousticSignal),
      0,
      1,
    );

    // 4. Gradual awareness buildup & decay (prevents abrupt omniscient jumps).
    let awareness = prev.awareness;
    let holdRemainingS = prev.holdRemainingS;

    if (peakSignal > config.minSignalFloor) {
      // Weak distant cues cap out below full tracking so stealth stays fair and readable.
      const signalCeiling = clamp(0.32 + peakSignal * 0.95, 0.32, 1);
      const gain = config.baseGainPerS * diff.gainRateScale * (0.28 + 1.55 * peakSignal) * dtS;
      if (awareness < signalCeiling) {
        awareness = Math.min(signalCeiling, awareness + gain);
      } else {
        // Gently ease down if the target pulled far away while still faintly sensed.
        awareness = Math.max(signalCeiling, awareness - config.baseDecayPerS * 0.45 * dtS);
      }
      holdRemainingS = config.signalHoldGraceS;
    } else {
      holdRemainingS = Math.max(0, holdRemainingS - dtS);
      if (holdRemainingS <= 0) {
        awareness = Math.max(0, awareness - config.baseDecayPerS * diff.decayRateScale * dtS);
      }
    }

    const level = resolveAwarenessLevel(awareness, prev.level, config);

    // 5. Synthesize bounded, uncertain contact datum (NEVER exact submarine coordinates).
    const certainty = clamp(
      activeChannel !== 'none'
        ? awareness * (0.42 + 0.58 * peakSignal)
        : prev.certainty * Math.exp(-dtS * 0.15),
      0,
      1,
    );

    let estimatedDatumM = prev.estimatedDatumM;
    let estimatedBearingDeg = prev.estimatedBearingDeg;
    let estimatedRangeM = prev.estimatedRangeM;
    let uncertaintyRadiusM = prev.uncertaintyRadiusM;

    if (activeChannel !== 'none' && awareness >= config.suspiciousDown) {
      const targetUnc = clamp(
        (config.minUncertaintyM +
          (1 - certainty) * (config.baseUncertaintyM + trueDistM * config.rangeUncertaintyRatio)) *
          diff.uncertaintyScale,
        config.minUncertaintyM,
        config.maxUncertaintyM,
      );
      // Smoothly tighten uncertainty radius as contact improves.
      uncertaintyRadiusM =
        prev.uncertaintyRadiusM > 0
          ? prev.uncertaintyRadiusM + (targetUnc - prev.uncertaintyRadiusM) * clamp(dtS * 1.4, 0, 1)
          : targetUnc;

      const shipHash = hashId(ship.id);
      const bucket = Math.floor(timeS / Math.max(0.5, config.estimateRefreshS));
      const offAngle = deterministicUnitOffset(config.seed ^ shipHash, bucket * 7 + 1) * Math.PI;
      const offMag =
        (0.32 + 0.58 * Math.abs(deterministicUnitOffset(config.seed ^ shipHash, bucket * 7 + 3))) *
        uncertaintyRadiusM;
      const estX = cues.positionM.x + Math.sin(offAngle) * offMag;
      const estZ = cues.positionM.z + Math.cos(offAngle) * offMag;
      estimatedDatumM = Object.freeze({ x: estX, z: estZ });
      estimatedBearingDeg = normalizeHeadingDeg(
        Math.atan2(estX - ship.positionM.x, estZ - ship.positionM.z) * RAD_TO_DEG,
      );
      estimatedRangeM = Math.hypot(estX - ship.positionM.x, estZ - ship.positionM.z);
    } else if (awareness <= config.clearThreshold) {
      // Awareness fully dissipated -> forget contact cleanly.
      estimatedDatumM = null;
      estimatedBearingDeg = null;
      estimatedRangeM = null;
      uncertaintyRadiusM = 0;
    } else if (estimatedDatumM !== null) {
      // Signal lost: freeze last uncertain datum and gradually expand uncertainty ring.
      uncertaintyRadiusM = Math.min(
        config.maxUncertaintyM,
        uncertaintyRadiusM + config.uncertaintyGrowthPerS * dtS,
      );
    }

    // 6. Emit standard `VesselIntelEvent`s into the existing FSM (rate-limited, never omniscient).
    let lastEmitTimeS = prev.lastEmitTimeS;
    let alertEmitted = prev.alertEmitted;
    let contactLostEmitted = prev.contactLostEmitted;
    const emitted: VesselIntelEvent[] = [];
    const canEmit = timeS - lastEmitTimeS >= config.intelEmitIntervalS;

    if (torpedoAlertCue && awareness >= diff.alertEmitThreshold && canEmit) {
      emitted.push({
        kind: 'torpedoAlert',
        bearingDeg: torpedoAlertCue.bearingDeg,
        estimatedRangeM: torpedoAlertCue.rangeM,
        ...(estimatedDatumM ? { positionM: estimatedDatumM } : {}),
        confidence: clamp(Math.max(awareness, 0.8), 0, 1),
        source: 'perception:torpedo',
      });
      lastEmitTimeS = timeS;
      alertEmitted = true;
      contactLostEmitted = false;
    } else if (activeChannel !== 'none' && estimatedDatumM !== null) {
      if (awareness >= diff.trackEmitThreshold && (canEmit || prev.level !== 'TRACKING')) {
        emitted.push({
          kind: visualSignal >= acousticSignal ? 'visualSighting' : 'acousticContact',
          positionM: estimatedDatumM,
          ...(estimatedBearingDeg !== null ? { bearingDeg: estimatedBearingDeg } : {}),
          ...(estimatedRangeM !== null ? { estimatedRangeM } : {}),
          confidence: clamp(0.78 + 0.18 * certainty, 0.78, 0.96),
          source: `perception:${activeChannel}`,
        });
        lastEmitTimeS = timeS;
        alertEmitted = true;
        contactLostEmitted = false;
      } else if (awareness >= diff.alertEmitThreshold && (canEmit || !alertEmitted)) {
        emitted.push({
          kind: visualSignal > acousticSignal * 1.15 ? 'visualSighting' : 'acousticContact',
          positionM: estimatedDatumM,
          ...(estimatedBearingDeg !== null ? { bearingDeg: estimatedBearingDeg } : {}),
          ...(estimatedRangeM !== null ? { estimatedRangeM } : {}),
          // Keep tentative alert confidence strictly below encounter threshold (0.75).
          confidence: clamp(0.42 + 0.24 * awareness, 0.42, 0.68),
          source: `perception:${activeChannel}`,
        });
        lastEmitTimeS = timeS;
        alertEmitted = true;
        contactLostEmitted = false;
      }
    } else if (activeChannel === 'none') {
      if (alertEmitted && !contactLostEmitted && awareness <= config.trackLossThreshold) {
        emitted.push({
          kind: 'contactLost',
          source: 'perception:decay',
        });
        contactLostEmitted = true;
        lastEmitTimeS = timeS;
      }
      if (alertEmitted && awareness <= config.clearThreshold) {
        emitted.push({
          kind: 'allClear',
          source: 'perception:clear',
        });
        alertEmitted = false;
        contactLostEmitted = false;
        lastEmitTimeS = timeS;
      }
    }

    if (emitted.length > 0) {
      eventsByShipId.set(ship.id, emitted);
    }

    const nextPerception: VesselPerceptionState = Object.freeze({
      awareness,
      level,
      visualSignal,
      acousticSignal,
      sonarSignal: 0,
      activeChannel,
      certainty,
      effectiveVisualRangeM,
      effectiveAcousticRangeM,
      effectiveSonarRangeM: 0,
      estimatedDatumM,
      estimatedBearingDeg,
      estimatedRangeM,
      uncertaintyRadiusM,
      holdRemainingS,
      lastEmitTimeS,
      alertEmitted,
      contactLostEmitted,
    });

    nextShips.push({ ...ship, perception: nextPerception });
    anyShipUpdated = true;
  }

  return {
    ships: anyShipUpdated ? nextShips : ships,
    eventsByShipId,
  };
}
